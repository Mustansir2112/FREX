/**
 * Deterministic recorded-provider Demo Mode.
 *
 * Uses the real Vite plugin, extension UI, WebSocket protocol, resolver, context builder,
 * scope policy, 3-tier patcher, classifier, and transaction journal — substituting only the
 * cloud LLM call so technical demonstrations work offline with zero API credentials.
 */
import type { Edit, Patch } from 'frex-shared';
import {
  EMPTY_USAGE,
  type PatchRequest,
  type Provider,
  type ProviderResult,
  type StreamHandlers,
} from './types.js';

function extractFileContents(fileBlock: string): Map<string, string> {
  const files = new Map<string, string>();
  const re = /<(?:file|related_file) path="([^"]+)"[^>]*>\n([\s\S]*?)<\/(?:file|related_file)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fileBlock)) !== null) {
    const clean = m[2]!.replace(/^\s*\d+\| /gm, '');
    files.set(m[1]!, clean);
  }
  return files;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

/**
 * Produces an unambiguous search/replace Edit anchored around `targetLine`
 * by including full `<source_range>` (and enclosing parent lines if needed)
 * so repeated class names across sibling sections never trigger PATCH_UNMATCHED.
 */
function makeUniqueEdit(
  file: string,
  src: string,
  targetLine: number,
  snippet: string,
  oldSub: string,
  newSub: string,
): Edit {
  if (snippet && snippet.includes(oldSub) && countOccurrences(src, snippet) === 1) {
    return {
      file,
      search: snippet,
      replace: snippet.replace(oldSub, newSub),
    };
  }

  const lines = src.split(/\r?\n/);
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const center = Math.max(0, Math.min(lines.length - 1, targetLine - 1));
  let start = Math.max(0, center - 1);
  let end = Math.min(lines.length - 1, center + 1);

  for (let radius = 0; radius < 8; radius++) {
    start = Math.max(0, center - radius);
    end = Math.min(lines.length - 1, center + radius);
    const block = lines.slice(start, end + 1).join(eol);
    if (block.includes(oldSub) && countOccurrences(src, block) === 1) {
      // Replace the occurrence closest to center line within block
      const relIdx = lines.slice(start, center).join(eol).length;
      const hitAt = block.indexOf(oldSub, relIdx);
      const replaceAt = hitAt !== -1 ? hitAt : block.indexOf(oldSub);
      const updated =
        block.slice(0, replaceAt) + newSub + block.slice(replaceAt + oldSub.length);
      return { file, search: block, replace: updated };
    }
  }

  return { file, search: oldSub, replace: newSub };
}

function buildDemoPatch(req: PatchRequest): Patch {
  const prompt = req.blocks.turnBlock;
  const locMatch = /location:\s+([^:\n]+):(\d+):(\d+)/.exec(prompt);
  const targetFile = locMatch?.[1]?.trim() || 'src/App.tsx';
  const targetLine = locMatch?.[2] ? Number(locMatch[2]) : 1;
  const files = extractFileContents(req.blocks.fileBlock);
  const src = files.get(targetFile) ?? '';
  const reqText = (/<request>\n([\s\S]*?)<\/request>/.exec(prompt)?.[1] ?? '').toLowerCase();
  const rangeMatch = /<source_range>\n([\s\S]*?)\n<\/source_range>/.exec(prompt);
  const snippet = rangeMatch?.[1] ?? '';

  // 1. Modal footer center/right-align
  if (targetFile.endsWith('Modal.tsx') && snippet.includes('<footer className="flex">')) {
    return {
      kind: 'cosmetic',
      rationale: '[DEMO MODE] Right-align footer actions and add spacing.',
      shadowCss: 'justify-content: flex-end; gap: 0.5rem;',
      edits: [
        makeUniqueEdit(
          targetFile,
          src,
          targetLine,
          snippet,
          '<footer className="flex">',
          '<footer className="flex justify-end gap-2">',
        ),
      ],
    };
  }

  // 2. Structural JSX update on clicked heading/element
  if (reqText.includes('text') || reqText.includes('heading') || reqText.includes('badge') || reqText.includes('structural')) {
    const targetToMatch = snippet || src;
    const hMatch = /<(h[1-6]|p|button|span)[^>]*>([^<]+)<\/\1>/.exec(targetToMatch);
    if (hMatch) {
      return {
        kind: 'structural',
        rationale: '[DEMO MODE] Structural JSX update (requires explicit Review -> Preview on disk).',
        shadowCss: null,
        edits: [
          makeUniqueEdit(
            targetFile,
            src,
            targetLine,
            snippet,
            hMatch[0],
            hMatch[0].replace(hMatch[2]!, `${hMatch[2]!.trim()} (Updated)`),
          ),
        ],
      };
    }
  }

  // 3. Cosmetic className edit anchored uniquely to the clicked <source_range>
  const classMatch = /className="([^"]*)"/.exec(snippet);
  if (classMatch) {
    const nextClass = reqText.includes('red')
      ? `${classMatch[1]} bg-red-600 text-white`
      : reqText.includes('green')
        ? `${classMatch[1]} bg-emerald-600 text-white`
        : reqText.includes('blue')
          ? `${classMatch[1]} bg-blue-600 text-white`
          : `${classMatch[1]} ring-2 ring-indigo-500`;
    const css = reqText.includes('red')
      ? 'background-color: rgb(220, 38, 38); color: rgb(255, 255, 255);'
      : reqText.includes('green')
        ? 'background-color: rgb(5, 150, 105); color: rgb(255, 255, 255);'
        : reqText.includes('blue')
          ? 'background-color: rgb(37, 99, 235); color: rgb(255, 255, 255);'
          : 'outline: 2px solid rgb(99, 102, 241); outline-offset: 2px;';
    return {
      kind: 'cosmetic',
      rationale: '[DEMO MODE] Cosmetic style override on the selected element.',
      shadowCss: css,
      edits: [
        makeUniqueEdit(
          targetFile,
          src,
          targetLine,
          snippet,
          classMatch[0],
          `className="${nextClass.trim()}"`,
        ),
      ],
    };
  }

  // 4. Fallback attribute update anchored uniquely
  const openTag = /<([A-Za-z][\w.]*)([^>]*)>/.exec(snippet);
  if (openTag) {
    return {
      kind: 'structural',
      rationale: '[DEMO MODE] Structural attribute update on selected element.',
      shadowCss: null,
      edits: [
        makeUniqueEdit(
          targetFile,
          src,
          targetLine,
          snippet,
          openTag[0],
          `<${openTag[1]}${openTag[2]} data-demo-edited="true">`,
        ),
      ],
    };
  }

  return {
    kind: 'structural',
    rationale: '[DEMO MODE] No matching JSX snippet found in provided target.',
    shadowCss: null,
    edits: [{ file: targetFile, search: 'NONEXISTENT_SNIPPET', replace: '' }],
  };
}

export class DemoProvider implements Provider {
  readonly name = 'demo-recorded';

  async proposePatch(req: PatchRequest, handlers: StreamHandlers = {}): Promise<ProviderResult> {
    if (req.signal?.aborted) {
      throw new Error('Aborted');
    }
    handlers.onDelta?.('[DEMO MODE] Generating deterministic patch...');
    const patch = buildDemoPatch(req);
    return {
      patch,
      usage: { ...EMPTY_USAGE, inputTokens: 120, outputTokens: 45 },
      history: req.history,
    };
  }
}
