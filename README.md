# FREX

Click an element in your running React app, describe the change in plain
language, and get the edit applied to your actual source file — reviewable,
and revertible with one click.

FREX is three pieces that talk to each other locally. Nothing leaves your
machine except the prompt itself, and only to your configured model provider (Groq / Gemini), only from the daemon.

| Piece | What it does |
|---|---|
| `packages/frex-plugin` | A Vite plugin. During dev only, it tags every JSX element with its source location so the browser can map a clicked node back to a line of code. |
| `packages/frex-daemon` | A local Node process. Owns the API key, resolves what you clicked to a source range, calls the model, applies the patch, and journals every write so it can be undone. |
| `frex_UI` | A browser extension. The element picker and the command bar. |
| `packages/frex-shared` | Types both sides import, so a protocol mismatch is a compile error rather than a silent runtime no-op. |

The design docs are in [docs/](docs/) — start with
[docs/README.md](docs/README.md). If you want to understand the code itself,
[docs/04-CODE-WALKTHROUGH.md](docs/04-CODE-WALKTHROUGH.md) goes file by file
and explains the library calls as it goes.

## Status

All 8 build phases are implemented and tested. Known gaps:

- `shouldAcceptFuzzy` in `packages/frex-daemon/src/patcher.ts` is not
  implemented. It only affects the last-resort fuzzy match tier; a turn that
  reaches it fails with an error instead of applying anything.
- Route A (the instant CSS preview) is covered by tests but has not been
  exercised in a real browser.

## Requirements

- Node 20+
- A Chromium browser (Firefox works too — build with `-b firefox`)
- A free Groq API key (`GROQ_API_KEY`) or Gemini API key (`GEMINI_API_KEY`), for anything that calls the model

## Setup

```bash
npm install
npm run build:all
```

Put your API key somewhere the daemon can find it. Either an environment
variable:

```bash
export GROQ_API_KEY=gsk_...
# or: export GEMINI_API_KEY=AIzaSy...
```

or `~/.frex/config.json`, which also lets you change the model and effort:

```json
{
  "groqApiKey": "gsk_...",
  "model": "llama-3.3-70b-versatile"
}
```

The environment variable wins if both are set. **The key never leaves the
daemon** — not into a frame, not into a log, and never to the extension.

Without a key everything except the model call still works: picking,
anchoring, and source resolution. `turn.submit` reports `NO_API_KEY`.

## Running it

Four things, in this order. The order matters for step 3 — see below.

**1. Start the daemon.**

```bash
npm run daemon
```

It mints a fresh pairing token, writes `~/.frex/daemon-9999.json`, and prints
a banner. Use `--port` if 9999 is taken, and `--root <dir>` to point it at
your own project instead of the bundled fixture.

**2. Load the extension.**

```bash
npm run ext
```

WXT opens a browser with the extension loaded. To load it manually instead:
`npm run build -w frex-extension`, then in `chrome://extensions` turn on
Developer mode and "Load unpacked" → `frex_UI/.output/chrome-mv3`.

**3. Start your dev server — after the daemon.**

```bash
npm run fixture
```

The plugin reads the daemon's lockfile when the dev server boots and injects
the token into the page. Start the dev server first and it finds no lockfile,
so the extension never gets a token and the connection dot stays red. Restart
the dev server and it pairs.

To use your own project instead of the fixture, add the plugin to its Vite
config — **before** the React plugin, which compiles JSX away:

```ts
import { frex } from 'frex-plugin';

export default defineConfig({
  plugins: [frex(), react()],
});
```

and run the daemon with `--root` pointing at that project.

**4. Use it.**

Open the app, press **Ctrl+Shift+F** (or click the toolbar icon) to arm the
picker. Hover to highlight, `↑`/`↓` to select a parent or come back down,
click to pick. Type what you want changed and press Enter.

## What happens to your files

FREX writes to your source files before you accept anything. That is
deliberate — it is the only way to show you the change actually rendering —
and the command bar always says which state you are in:

- **preview only — file unchanged** — a CSS approximation is painted over the
  page. Your file has not been touched.
- **file modified** — the edit is in your file right now. Vite has
  hot-reloaded it.
- **fuzzy match — review** — the model's search text did not match exactly and
  was located by similarity. Read the diff before accepting.

**Accept** keeps the change. **Reject** restores the exact original bytes.
Refinements stack, so **Undo step** peels off one and **Discard all** unwinds
the session. Closing the bar with anything pending discards it rather than
leaving it behind.

Three guarantees, each covered by a test:

- FREX never overwrites an edit you made yourself. If you change the file
  while the model is working, or after a preview, the write or the revert is
  refused and the bar tells you why.
- A patch applies completely or not at all.
- If the model's search text matches more than one place, that is a failure.
  No tier is allowed to guess which one you meant.

Originals and a journal live in `.frex/` inside your project, which ignores
itself via its own `.gitignore`. If the daemon is killed mid-review, the next
start reports what was left behind and offers `--revert-orphans` or
`--keep-orphans`.

## Tests

```bash
npm test
```

Runs the plugin and daemon suites (`node:test`), the extension suite (Vitest +
happy-dom), and three checks against real processes: server-side rendering of
the annotated fixture, the full token-pairing chain, and a Route B write
against a live Vite dev server to confirm HMR actually sees an atomic rename.

`npm run smoke:live` makes one real API call. It needs a key, costs money, and
is deliberately not part of `npm test`.

## Security model

Four independent locks, because no single one is sufficient. The details are
in [docs/01-HLD.md](docs/01-HLD.md) §2, and the code is in
`packages/frex-daemon/src/security.ts` and `fsjail.ts`.

1. The daemon binds loopback only — both `127.0.0.1` and `::1`, never
   `0.0.0.0`.
2. Connections must come from a loopback page or an extension origin, and the
   `Host` header must be a loopback literal, which defeats DNS rebinding.
3. A 256-bit token, minted per daemon run, compared in constant time. It
   reaches the browser only by being injected into pages your own dev server
   served.
4. Every path is resolved through a jail: inside the project root after
   symlinks are resolved, never `.git`, `node_modules` or `.frex`, and only
   source and stylesheet extensions.

The daemon never executes anything from your project. `tailwind.config.ts` and
`package.json` are read as text, never imported.
