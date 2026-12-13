import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  compose,
  buildProfileBlock,
  buildFileBlock,
  buildTurnBlock,
  stripLineNumbers,
  SYSTEM_PROMPT,
  PROPOSE_PATCH_TOOL,
  toPatch,
  buildMessages,
} from '../dist/index.js';

const profile = {
  root: '/p',
  stylingEngine: 'tailwind',
  uiLibraries: ['lucide-react', 'clsx'],
  tailwindTheme: '@theme {\n  --color-brand: #f06;\n}',
  framework: 'react',
  typescript: true,
  fingerprint: 'abc123',
};

const source = `export function Modal() {\n  return <footer className="flex">x</footer>;\n}`;
const range = { file: 'src/Modal.tsx', startLine: 2, startCol: 10, endLine: 2, endCol: 45, text: '<footer className="flex">x</footer>' };
const selection = {
  anchor: { id: 'c8563719', file: 'src/Modal.tsx', line: 2, col: 10, tag: 'footer' },
  rect: { x: 0, y: 0, w: 100, h: 40 },
  computed: { display: 'flex', justifyContent: 'flex-start', gap: '0px' },
  domSketch: '<footer class="flex">x</footer>',
  ancestors: [],
  domTag: 'footer',
};
const input = (over = {}) => ({ profile, range, selection, source, siblings: [], prompt: 'right-align these', ...over });

describe('cache stability — the prefix must be byte-identical', () => {
  test('the profile block is deterministic', () => {
    assert.equal(buildProfileBlock(profile), buildProfileBlock({ ...profile }));
  });

  test('ui library order does not change the profile block', () => {
    // An unsorted list would reorder between runs and invalidate breakpoint 2.
    const a = buildProfileBlock({ ...profile, uiLibraries: ['clsx', 'lucide-react'] });
    const b = buildProfileBlock({ ...profile, uiLibraries: ['lucide-react', 'clsx'] });
    assert.equal(a, b);
  });

  test('sibling stylesheet order does not change the file block', () => {
    const s1 = { path: 'src/a.css', content: 'a{}' };
    const s2 = { path: 'src/b.css', content: 'b{}' };
    assert.equal(buildFileBlock('src/M.tsx', source, [s1, s2]), buildFileBlock('src/M.tsx', source, [s2, s1]));
  });

  test('the stable blocks do not change when only the prompt changes', () => {
    // This is the property refinement turns depend on: a new prompt must not
    // touch anything before the last breakpoint.
    const a = compose(input({ prompt: 'right-align these' }));
    const b = compose(input({ prompt: 'no, center them instead' }));
    assert.equal(a.profileBlock, b.profileBlock);
    assert.equal(a.fileBlock, b.fileBlock);
    assert.notEqual(a.turnBlock, b.turnBlock);
  });

  test('the stable blocks do not change when computed styles change', () => {
    const a = compose(input());
    const b = compose(input({ selection: { ...selection, computed: { display: 'block' } } }));
    assert.equal(a.profileBlock, b.profileBlock);
    assert.equal(a.fileBlock, b.fileBlock);
  });

  test('the prompt never leaks into a cached block', () => {
    const c = compose(input({ prompt: 'UNIQUE_SENTINEL_42' }));
    assert.ok(!c.profileBlock.includes('UNIQUE_SENTINEL_42'));
    assert.ok(!c.fileBlock.includes('UNIQUE_SENTINEL_42'));
    assert.ok(c.turnBlock.includes('UNIQUE_SENTINEL_42'));
  });

  test('the profile fingerprint is not rendered into the prompt', () => {
    // It is a cache key for the daemon, not information for the model, and it
    // changes whenever a config mtime does.
    assert.ok(!buildProfileBlock(profile).includes('abc123'));
  });
});

describe('the system prompt is frozen', () => {
  test('contains no interpolated volatile values', () => {
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(SYSTEM_PROMPT), 'no dates');
    assert.ok(!SYSTEM_PROMPT.includes('src/'), 'no file paths');
    assert.ok(!SYSTEM_PROMPT.includes('${'), 'no template leftovers');
  });

  test('states the rules the pipeline relies on', () => {
    assert.match(SYSTEM_PROMPT, /byte-for-byte/);
    assert.match(SYSTEM_PROMPT, /shadow_css/);
    assert.match(SYSTEM_PROMPT, /text content/); // text edits are structural — the classifier agrees
  });
});

describe('the tool schema', () => {
  test('is strict, so the API validates the arguments', () => {
    assert.equal(PROPOSE_PATCH_TOOL.strict, true);
    assert.equal(PROPOSE_PATCH_TOOL.input_schema.additionalProperties, false);
  });

  test('requires every field the patch needs', () => {
    assert.deepEqual([...PROPOSE_PATCH_TOOL.input_schema.required].sort(), ['edits', 'kind', 'rationale', 'shadow_css']);
  });

  test('nested edit objects are closed too', () => {
    const items = PROPOSE_PATCH_TOOL.input_schema.properties.edits.items;
    assert.equal(items.additionalProperties, false);
    assert.deepEqual([...items.required].sort(), ['file', 'replace', 'search']);
  });
});

describe('block content', () => {
  test('the profile block carries engine, libraries and theme', () => {
    const b = buildProfileBlock(profile);
    assert.match(b, /styling_engine: tailwind/);
    assert.match(b, /ui_libraries: clsx, lucide-react/);
    assert.match(b, /--color-brand/);
  });

  test('the profile block omits the theme section when there is none', () => {
    assert.ok(!buildProfileBlock({ ...profile, tailwindTheme: null }).includes('tailwind_theme'));
  });

  test('the file block numbers lines', () => {
    const b = buildFileBlock('src/Modal.tsx', 'a\nb\nc', []);
    assert.match(b, /1\| a\n2\| b\n3\| c/);
  });

  test('the turn block carries target, rendered styles and request', () => {
    const t = buildTurnBlock(range, selection, '  right-align these  ');
    assert.match(t, /jsx_tag: footer/);
    assert.match(t, /location: src\/Modal\.tsx:2:10/);
    assert.match(t, /justifyContent: flex-start/);
    assert.match(t, /<request>\nright-align these\n<\/request>/); // trimmed
  });

  test('compose renders related_file blocks and scope block deterministically', () => {
    const c = compose(
      input({
        relatedFiles: [
          { path: 'src/pages/Pricing.tsx', role: 'call-site', content: '<Button />' },
          { path: 'src/components/Button.styles.ts', role: 'style', content: 'export const s = 1;' },
        ],
        scope: 'instance',
        scopeInfo: {
          canScopeToInstance: true,
          instanceTargetFile: 'src/pages/Pricing.tsx',
          globalTargetFile: 'src/components/Button.tsx',
          usageCount: 4,
          sampleUsageFiles: ['src/pages/Pricing.tsx', 'src/pages/Home.tsx'],
        },
      }),
    );
    assert.match(c.fileBlock, /<related_file path="src\/components\/Button\.styles\.ts" role="style">/);
    assert.match(c.fileBlock, /<related_file path="src\/pages\/Pricing\.tsx" role="call-site">/);
    assert.match(c.turnBlock, /<scope mode="instance">/);
    assert.match(c.turnBlock, /shared_usage_count: 4/);
  });
});

describe('stripLineNumbers', () => {
  test('removes a copied numbered-listing prefix', () => {
    assert.equal(stripLineNumbers(' 9| <footer>\n10|   x\n11| </footer>'), '<footer>\n  x\n</footer>');
  });

  test('leaves ordinary text alone', () => {
    assert.equal(stripLineNumbers('<footer className="flex">'), '<footer className="flex">');
  });

  test('does not strip when only SOME lines look numbered', () => {
    // A real line of code could start with "1| " — only strip a consistent listing.
    const mixed = '1| a\nplain line';
    assert.equal(stripLineNumbers(mixed), mixed);
  });

  test('preserves indentation after the prefix', () => {
    assert.equal(stripLineNumbers('3|     deep'), '    deep');
  });
});

describe('toPatch', () => {
  const strip = stripLineNumbers;
  const ok = {
    kind: 'cosmetic',
    rationale: 'Right-aligns the footer.',
    shadow_css: 'justify-content: flex-end; gap: 0.5rem;',
    edits: [{ search: '<footer className="flex">', replace: '<footer className="flex justify-end gap-2">' }],
  };

  test('converts a valid tool input', () => {
    const { patch } = toPatch(ok, 'src/Modal.tsx', strip);
    assert.equal(patch.kind, 'cosmetic');
    assert.equal(patch.shadowCss, 'justify-content: flex-end; gap: 0.5rem;');
    assert.equal(patch.edits[0].file, 'src/Modal.tsx');
  });

  test('stamps the SESSION file on every edit when no allowlist is provided', () => {
    // Legacy 3-arg call stamps targetFile cleanly
    const hostile = { ...ok, edits: [{ ...ok.edits[0], file: '../../.bashrc' }] };
    assert.equal(toPatch(hostile, 'src/Modal.tsx', strip).patch.edits[0].file, 'src/Modal.tsx');
  });

  test('validates multi-file edits against allowedFiles and rejects unallowed paths', () => {
    const allow = new Set(['src/Modal.tsx', 'src/pages/PricingPage.tsx']);
    const multi = {
      kind: 'cosmetic',
      rationale: 'Update button on PricingPage only',
      shadow_css: 'color: red;',
      edits: [
        { file: 'src/pages/PricingPage.tsx', search: '<Button>', replace: '<Button className="bg-red-600">' },
      ],
    };
    const okRes = toPatch(multi, 'src/Modal.tsx', strip, allow);
    assert.equal(okRes.patch.edits[0].file, 'src/pages/PricingPage.tsx');
    assert.equal(okRes.patch.kind, 'structural'); // editing another file cannot use Route A shadow_css

    const evil = {
      ...multi,
      edits: [{ file: '../../etc/passwd', search: 'a', replace: 'b' }],
    };
    const badRes = toPatch(evil, 'src/Modal.tsx', strip, allow);
    assert.ok('error' in badRes);
  });

  test('downgrades cosmetic-without-css to structural', () => {
    // Route A needs CSS to inject. A cosmetic claim with none is unpreviewable.
    const { patch } = toPatch({ ...ok, shadow_css: null }, 'src/Modal.tsx', strip);
    assert.equal(patch.kind, 'structural');
    assert.equal(patch.shadowCss, null);
  });

  test('drops shadow_css on structural patches', () => {
    const { patch } = toPatch({ ...ok, kind: 'structural' }, 'src/Modal.tsx', strip);
    assert.equal(patch.shadowCss, null);
  });

  test('strips copied line numbers from search and replace', () => {
    const numbered = { ...ok, edits: [{ search: '2|   <footer>', replace: '2|   <footer className="x">' }] };
    const { patch } = toPatch(numbered, 'src/Modal.tsx', strip);
    assert.equal(patch.edits[0].search, '  <footer>');
  });

  for (const [label, bad] of [
    ['non-object', 'nope'],
    ['bad kind', { ...ok, kind: 'maybe' }],
    ['empty edits', { ...ok, edits: [] }],
    ['missing edits', { kind: 'cosmetic', rationale: '', shadow_css: null }],
    ['empty search', { ...ok, edits: [{ search: '', replace: 'x' }] }],
    ['non-string replace', { ...ok, edits: [{ search: 'a', replace: 5 }] }],
  ]) {
    test(`rejects ${label} with a message usable as retry feedback`, () => {
      const r = toPatch(bad, 'src/Modal.tsx', strip);
      assert.ok('error' in r);
      assert.ok(r.error.length > 0);
    });
  }
});

describe('buildMessages', () => {
  const blocks = compose(input());

  test('first turn carries system prompt and full user context', () => {
    const m = buildMessages(blocks, []);
    assert.equal(m.length, 2);
    assert.equal(m[0].role, 'system');
    assert.equal(m[1].role, 'user');
    assert.ok(m[1].content.includes('src/Modal.tsx'));
  });

  test('a refinement turn appends only the new turn block', () => {
    const first = buildMessages(blocks, []);
    const history = [...first, { role: 'assistant', content: 'prior' }];
    const next = buildMessages(compose(input({ prompt: 'more spacing' })), history);
    assert.equal(next.length, 4);
    assert.equal(next.at(-1).role, 'user');
    assert.ok(next.at(-1).content.includes('more spacing'));
  });

  test('a refinement turn leaves the earlier messages identical', () => {
    const first = buildMessages(blocks, []);
    const history = [...first, { role: 'assistant', content: 'prior' }];
    const next = buildMessages(compose(input({ prompt: 'again' })), history);
    assert.equal(JSON.stringify(next.slice(0, 3)), JSON.stringify(history));
  });
});
describe('refinement conversation — threading turns forward', () => {
  const blocks = compose(input());

  function converse(turns) {
    let history = [];
    const sent = [];
    for (let i = 0; i < turns; i++) {
      const messages = buildMessages(compose(input({ prompt: `turn ${i}` })), history);
      sent.push(messages);
      history = [
        ...messages,
        {
          role: 'assistant',
          tool_calls: [{ id: `call_${i}`, type: 'function', function: { name: 'propose_patch', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: `call_${i}`, content: 'Patch evaluated' },
      ];
    }
    return sent;
  }

  test('turn 1 includes system prompt and full context', () => {
    const first = buildMessages(blocks, []);
    assert.equal(first.length, 2);
    assert.equal(first[0].role, 'system');
    assert.equal(first[1].role, 'user');
    assert.ok(first[1].content.includes('src/Modal.tsx'));
  });

  test('subsequent turns append only the new turn block', () => {
    const history = [
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: 'turn 1' },
      { role: 'assistant', content: 'prior' },
    ];
    const next = buildMessages(compose(input({ prompt: 'more spacing' })), history);
    assert.equal(next.length, 4);
    assert.equal(next.at(-1).role, 'user');
    assert.ok(next.at(-1).content.includes('more spacing'));
  });

  test('conversations thread correctly across multiple turns', () => {
    const sent = converse(3);
    assert.equal(sent.length, 3);
    assert.ok(sent[2].length > sent[1].length);
    assert.equal(sent[2].at(-1).role, 'user');
  });
});

