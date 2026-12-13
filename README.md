# FREX

Click an element in your running React app, describe the change in plain
language, and get the edit applied to your actual source files — reviewable,
instance-aware, and revertible with one click.

FREX is four pieces that talk to each other locally. Nothing leaves your
machine except the prompt context itself, and only to your configured AI
provider(s) in user-defined priority order directly from the daemon.

| Piece | What it does |
|---|---|
| `packages/frex-plugin` | A Vite plugin. During dev only, it tags every JSX element with its source location so the browser can map clicked DOM nodes (and React Fiber call sites) back to source. |
| `packages/frex-daemon` | A local Node process. Owns the API keys, resolves multi-file component dependencies & blast radius, manages priority-based LLM failover (`Claude -> Gemini -> GPT -> Groq`), validates patches across files, and journals every write for atomic rollback. |
| `frex_UI` | A Chrome MV3 browser extension. The element picker, React Fiber call-site inspector, draggable CommandBar with Scope Toggle (`This instance` vs `Global`), diff viewer, and in-browser BYOK Settings UI. |
| `packages/frex-shared` | Types and wire protocol definitions shared across daemon and extension. |

Design documentation lives in [docs/](docs/) — start with
[docs/README.md](docs/README.md), [ARCHITECTURE.md](ARCHITECTURE.md), or
[docs/04-CODE-WALKTHROUGH.md](docs/04-CODE-WALKTHROUGH.md).

## Key Capabilities

- **Multi-Provider Priority Failover (`Claude -> Gemini -> GPT -> Groq`)**: Configure API keys directly inside the extension via the **⚙️ Settings** modal or the Chrome Extension Options page (or `.env` / `~/.frex/config.json`). If a provider hits rate limits (429), quota exhaustion, or auth errors, FREX automatically fails over to the next active provider without losing conversation history. Models are locked to optimal verified defaults (`claude-3-7-sonnet-20250219`, `gemini-2.5-flash`, `gpt-4o`, `qwen/qwen3.8-27b`).
- **Segregated Multi-File Component Support**: Automatically traces relative imports and barrel re-exports (`index.ts`) across component definitions, style modules (`.styles.ts`, `.module.css`), custom hooks, types, and caller pages up to depth 2, supporting atomic multi-file patches and full multi-file rollbacks.
- **Instance-Scoped vs. Global Edits**: Recovers the React Fiber call-site chain even when global components (`<Button>`) do not spread `...props`. Computes component blast radius across the project and lets you toggle **This instance** (edits the call site without mutating sibling pages; Route A previews highlight only that exact DOM node) vs. **Global** (updates the shared component definition).
- **Draggable CommandBar & Two-Phase Preview**: Drag the CommandBar header anywhere on screen (persisted per session) to inspect underneath.

## Requirements

- Node 20+
- A Chromium browser (Firefox works too — build with `-b firefox`)
- At least one API key (**Anthropic Claude**, **Google Gemini**, **OpenAI GPT**, or **Groq**) entered via the extension's **⚙️ Settings** UI (or environment variables / `~/.frex/config.json`)

## Setup

```bash
npm install
npm run build:all
```

### Configuring API Keys (Zero File Editing Required)

Open the FREX CommandBar in your browser and click the **⚙️ Settings** icon (or open **Extension options** from `chrome://extensions`). Add one or more keys, toggle providers on/off, reorder priorities with `▲`/`▼`, and click **Save & Apply** — keys persist in `chrome.storage.local` and sync to the daemon automatically.

For headless CLI/testing setups, `.env` or `~/.frex/config.json` is also supported (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`).

Without any key configured, picking, anchoring, and multi-file source resolution still work; `turn.submit` reports `NO_API_KEY`.

## Running it

**1. Start the daemon.**

```bash
npm run daemon
```

It mints a fresh pairing token, writes `~/.frex/daemon-9999.json`, and prints a banner. Use `--port` if 9999 is taken, and `--root <dir>` to point it at your own project instead of the bundled fixture.

**2. Load the extension.**

```bash
npm run ext
```

To load manually or build the distributable Chrome Web Store package:
- `npm run build -w frex-extension` → Load unpacked from `frex_UI/dist-ext` (or `frex_UI/.output/chrome-mv3`).
- `npm run zip -w frex-extension` → Generates `frex_UI/.output/frex-extension-0.0.0-chrome.zip`.

**3. Start your dev server — after the daemon.**

```bash
npm run fixture
```

The Vite plugin reads `~/.frex/daemon-<port>.json` when serving HTML so the extension auto-pairs. In your own project, place `frex()` **before** `react()` in `vite.config.ts`:

```ts
import { frex } from 'frex-plugin';

export default defineConfig({
  plugins: [frex(), react()],
});
```

**4. Use it.**

Press **Ctrl+Shift+F** (or click the toolbar icon) to arm the picker. Hover to highlight, `↑`/`↓` to walk parent elements, click to select. Choose **This instance** or **Global** when editing a shared component, describe your change, review the diff/preview, and click **Accept** or **Reject**.

## What happens to your files

FREX uses a two-phase commit model with an on-disk transaction journal (`.frex/journal.jsonl`):

- **preview only — file unchanged** — Route A injects scoped CSS onto the live page (`[data-frex-preview-target]` for instance scope or `[data-frex-id]` for global scope). No files are touched until you click **Accept**.
- **file modified** — Route B (structural changes, prop changes, or multi-file edits) writes to disk via `.frex/tmp` atomic staging so Vite HMR hot-reloads the real code.
- **fuzzy match — review** — search text was matched by similarity (Tier 3); review the diff before accepting.

**Accept** commits every file edited in the session. **Reject** / **Discard all** restores exact original bytes atomically across all files touched in the turn (`Journal.rollbackTurn`), refusing if you edited any of those files manually in the meantime.

## Tests

```bash
npm run test -w frex-shared
npm run test -w frex-plugin
npm run test -w frex-extension
```

And for daemon non-network unit/integration tests:

```bash
node --test packages/frex-daemon/test/classifier.test.mjs packages/frex-daemon/test/composer.test.mjs packages/frex-daemon/test/config.test.mjs packages/frex-daemon/test/context.test.mjs packages/frex-daemon/test/fallback.test.mjs packages/frex-daemon/test/fsjail.test.mjs packages/frex-daemon/test/journal.test.mjs packages/frex-daemon/test/multifile-turn.test.mjs packages/frex-daemon/test/patcher.test.mjs packages/frex-daemon/test/priority-chain.test.mjs packages/frex-daemon/test/resolver.test.mjs packages/frex-daemon/test/security.test.mjs packages/frex-daemon/test/sessions.test.mjs packages/frex-daemon/test/sniffer.test.mjs packages/frex-daemon/test/turn.test.mjs
```

Note: Socket/loopback server integration tests (`server.test.mjs`, `turn-server.test.mjs`) require binding/connecting to local sockets.

## Security model

Four independent locks (`packages/frex-daemon/src/security.ts` and `fsjail.ts`):

1. **Loopback bind only**: `127.0.0.1` and `::1`, never `0.0.0.0`.
2. **Strict Origin & Host lock**: Only `http://localhost:*`, `http://127.0.0.1:*`, and extension origins with literal loopback `Host` headers are permitted.
3. **256-bit Pairing Token**: Minted per daemon run, compared in constant time.
4. **Path Jail (`jail()`)**: Every read/write path in multi-file context resolution and patching is `realpath`-checked inside the project root, never touches `.git`, `node_modules`, or `.frex`, and only permits source/stylesheet extensions.
