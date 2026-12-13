# FREX Architecture & SOLID Refactoring Guide

## 1. Overview & Clean Architecture Principles

FREX (Visual-to-Code LLM Frontend Agent) bridges browser DOM & React Fiber inspection directly to safe multi-file local source manipulation. This document outlines the SOLID module architecture across `packages/frex-daemon`, `frex_UI`, `packages/frex-shared`, and `packages/frex-plugin`.

```mermaid
graph TD
    subgraph Browser ["Browser World"]
        P[Target Web App + Vite + React] -->|data-frex-* + React Fiber| EXT[Content Script / Shadow DOM]
        EXT -->|Settings / Options| CFGUI[SettingsModal & Options Page]
        CFGUI -->|chrome.storage.local| BG[Background Worker]
        EXT -->|browser.runtime RPC| BG
    end

    subgraph Transport ["Transport Layer"]
        BG -->|WebSocket ws://127.0.0.1:9999?token=...| SVR[Daemon Server Router]
        GATE[Security Gate] -->|Token & Origin Check| SVR
    end

    subgraph CoreDaemon ["Daemon Application Layer"]
        SVR --> SES[Session Handler]
        SVR --> TRN[Turn Coordinator]
        SES --> CTX[Context & Usage Analyzer]
        TRN --> CTX
        TRN --> COMP[Composer]
        TRN --> PROV[PriorityChainProvider: Claude -> Gemini -> GPT -> Groq]
        TRN --> PATCH[Multi-File 3-Tier Patcher]
        TRN --> CLAS[Multi-File Route Classifier]
        SES --> SNIFF[Project Sniffer]
        SVR --> JRN[Multi-File Write Journal]
    end

    subgraph Storage ["Filesystem & Persistence"]
        JRN --> ATOMIC[Atomic File Writer]
        JRN --> LOG[.frex/journal.jsonl]
        JRN --> BCK[.frex/backups/]
        ATOMIC --> DISK[Project Source Files]
    end
```

---

## 2. Directory Structure & Module Responsibilities

### `packages/frex-daemon/src`

#### `context/` (Multi-File Component Graph & Blast Radius)
- **`types.ts`**: Budgets (`MAX_CONTEXT_FILES`, `MAX_CONTEXT_CHARS`, `MAX_IMPORT_DEPTH`, `SCAN_FILE_LIMIT`, `SCAN_DEPTH`) and `ContextFile` / `ComponentContext` types.
- **`import-graph.ts`**: Babel static import/export extractor (`extractImports`), jailed module path resolver (`resolveModulePath`, `normalizeToRel`), 1-hop barrel follower (`resolveComponentDefinition`), and bounded dependency BFS (`gatherRelatedFiles`).
- **`usage-finder.ts`**: Bounded source walker (`findComponentUsages`) counting how many project files import a shared component for instance-vs-global scoping.
- **`index.ts`**: `buildComponentContext()` unifying call-site chains, component definitions, segregated style/type/hook files, and `ScopeAvailability`.

#### `classifier/` (Route A vs Route B Selection)
- **`types.ts`**: Data types (`DiffFacts`, `Route`, `COSMETIC_ATTRS`).
- **`ast-diff.ts`**: Babel AST parser and structural comparator extracting changes to imports, hooks, elements, identifiers, attributes, and text nodes.
- **`policy.ts`**: `classify()` and `classifyMultiFile()` enforcing the asymmetry rule: multi-file patches or edits outside the anchored file always route to B; only single-file verified cosmetic edits on the anchor file with valid CSS route to A.
- **`index.ts`**: Public module barrel.

#### `composer/` (Deterministic Prompt Assembly)
- **`contracts.ts`**: Frozen `SYSTEM_PROMPT` (including multi-file & `<scope>` rules), `PROPOSE_PATCH_TOOL` JSON Schema (`strict: true`, `edits[].file` required), and `ComposeInput`.
- **`line-numbers.ts`**: Numbered listing generator (`numberLines`) and prefix stripper (`stripLineNumbers`).
- **`formatters.ts`**: Deterministic XML block formatters (`buildProfileBlock`, `buildFileBlock` with `<related_file>`, `buildTurnBlock` with `<call_site_chain>`, `<scope>`, and multi-file `<current_file>`) sorted for prompt prefix caching.
- **`index.ts`**: `compose()` entry point.

#### `patcher/` (3-Tier Text Replacement Engine)
- **`types.ts`**: Result and edit types (`AppliedEdit`, `UnmatchedEdit`, `PatchResult`, `NormMatch`, `Window`).
- **`text-utils.ts`**: AST-free text operations (`detectEol`, `toEol`, `splitLines`, `lineSpans`, `minIndent`, `rebase`).
- **`exact.ts`**: Tier 1 exact string matcher (`occurrences`) strictly enforcing uniqueness.
- **`normalized.ts`**: Tier 2 matcher normalizing line endings and whitespace while tracking exact source byte offsets (`normalizeWithMap`, `normalizedMatch`, `reindentForTier2b`).
- **`fuzzy.ts`**: Tier 3 sliding window similarity and dynamic programming Levenshtein distance (`bestWindow`, `fuzzyScores`, `levenshtein`).
- **`policy.ts`**: Acceptance decision policy for fuzzy candidates (`shouldAcceptFuzzy`).
- **`index.ts`**: `applyEdits()` and atomic `applyMultiFileEdits()`, plus `describeUnmatched()`.

#### `sniffer/` (Project Profile & Styling Detection)
- **`types.ts`**: Dependency and configuration constants (`UI_LIBRARIES`, `TAILWIND_V3_CONFIGS`).
- **`fs-walker.ts`**: Safe bounded directory traversal (`findCssFiles`, `readText`, `readJson`).
- **`tailwind.ts`**: Tailwind v3 config file reader and v4 `@theme` brace matching parser.
- **`engine.ts`**: Styling engine heuristic (`tailwind`, `css-modules`, `styled-components`, `vanilla`).
- **`cache.ts`**: Mtime/size file fingerprinting and in-memory profile cache.
- **`index.ts`**: `sniff()`, `sniffCached()`, and `sniffWithSources()`.

#### `journal/` (Atomic Multi-File Transaction Safety & Rollback)
- **`types.ts`**: `JournalEntry`, `JournalState`, `JournalError`, `KEEP_BACKUPS`, `sha1`.
- **`atomic-write.ts`**: Staging in `.frex/tmp`, permission preservation, Windows `EPERM/EBUSY` retry loop, and `sleepSync`.
- **`log-store.ts`**: Append-only JSONL log writer and crash-tolerant parser keyed by `(turnId, file)` for multi-file turns.
- **`backups.ts`**: Per-turn/per-file backup creation and backup retention garbage collector (`cleanOldBackups`).
- **`index.ts`**: `Journal` transaction coordinator (`write`, `rollbackTurn`, `rollback`, `commitSession`, `revertSession`, `pending`).

#### `turn/` (Turn Execution Lifecycle)
- **`types.ts`**: `TurnOutcome`, `FileTurnOutput`, `TurnError`, `TurnDeps`, `TurnHandlers`.
- **`history-store.ts`**: `TurnHistoryStore` encapsulating per-session conversation memory, multi-file `listedHashes`, and operator notes.
- **`retry.ts`**: Two-attempt execution loop injecting structured error feedback while keeping cached prefixes intact.
- **`index.ts`**: `runTurn()` coordinator loading multi-file context, passing `allowedFiles` & `scope`, and preparing multi-file outputs.

#### `providers/` (Multi-LLM Priority Chain & BYOK Adapters)
- **`types.ts`**: Common `Provider` interface (`proposePatch`), `PatchRequest` (with `allowedFiles`), `toPatch` allowlist validation, and `ProviderError`.
- **`anthropic.ts`**: `AnthropicProvider` implementing Claude Messages API (`/v1/messages`) with native tool calling (`propose_patch`) and SSE stream parsing.
- **`openai-compatible.ts`**: `OpenAICompatibleProvider` unifying Google Gemini, OpenAI GPT, and Groq via Chat Completions streaming tool use.
- **`priority-chain.ts`**: `PriorityChainProvider` orchestrating priority failover (`Claude -> Gemini -> GPT -> Groq`). Intercepts 429 rate limits, 401/403 auth/quota errors, and 5xx outages to fail over seamlessly with live progress deltas.
- **`factory.ts`**: `createProviderChain()` enforcing fixed optimal `FIXED_MODELS` per provider.
- **`fallback.ts`**: Backward-compatible two-party delegation to `PriorityChainProvider`.

#### `server/` (Network Transport & Composition Root)
- **`types.ts`**: `DaemonOptions`, `Daemon`, `Client`, `PendingPatch` (supporting multi-file `PendingPatchFile[]`).
- **`transport.ts`**: Dual IPv4/IPv6 loopback HTTP listener, `WebSocketServer`, and frame senders.
- **`gate.ts`**: Security verification for pairing tokens, origin, and host headers.
- **`session-handler.ts`**: `session.open` command, path jail validation, multi-file context & blast-radius resolution, and `syncSession` multi-file re-anchoring.
- **`turn-handler.ts`**: Scoped turn submission, Route A deferred multi-file cache, Route B multi-file journal writes, and atomic `handleAccept` / `handleReject`.
- **`frame-router.ts`**: Client frame router including runtime BYOK configuration updates (`config.set`, `config.get`).
- **`index.ts`**: `createDaemon()` composition root.

---

### `frex_UI` (Chrome MV3 Extension)

#### `lib/` & `lib/session/`
- **`lib/fiber.ts`**: React Fiber walker (`readCallSiteChain`) recovering composite caller component frames even when components do not forward `...props`.
- **`lib/probe.ts`**: Computed styles, bounding rect, shallow DOM sketch, and structural CSS path generator (`computeInstanceKey`).
- **`lib/preview.ts`**: Route A scoped CSS injector (`applyPreview`, `scopedCss`, `watchTarget`) supporting single-instance isolation (`data-frex-preview-target`) vs. global anchor targeting.
- **`lib/settings-storage.ts`**: `chrome.storage.local` persistence and WebSocket `config.set` sync enforcing locked preset models.
- **`lib/session/`**: Client state machine (`types.ts`, `predicates.ts`, `frame-reducer.ts`, `action-reducer.ts`, `index.ts`) including `scope`, `scopeInfo`, `contextFiles`, and `set-scope` events.

#### `components/command-bar/` & `components/settings/`
- **`styles.ts`**: Style constants for panels, diff rows, pills, and inputs.
- **`useDraggable.ts`**: Pointer drag hook with viewport boundary clamping and `sessionStorage` position persistence.
- **`ScopeToggle.tsx`**: Segmented radio selector switching `This instance` vs. `Global` with usage count warnings and linked context file badge.
- **`DiffView.tsx`**: Line diff rendering (`EditDiff`, `DiffRow`) per edited file.
- **`Pills.tsx`**: Status badges (`DiskPill`, `TierPill`, `UsagePill`).
- **`PhaseViews.tsx`**: Phase screens (`OpeningView`, `GeneratingView`, `ErrorView`, `DecisionBanner`).
- **`ActionFooter.tsx`**: Decision action buttons (`Accept`, `Reject`, `Undo step`, `Discard all`, `Edit prompt`).
- **`components/settings/SettingsModal.tsx`** & **`entrypoints/options/`**: In-browser BYOK configuration modal and Chrome Options page for managing keys, enable toggles, and priority ranking across `Claude`, `Gemini`, `GPT`, and `Groq`.

---

## 3. SOLID Compliance Summary

1. **Single Responsibility Principle (SRP)**: Each file isolates one cohesive concern (e.g., `fiber.ts` reads React Fiber chains; `import-graph.ts` traces relative imports; `usage-finder.ts` scans component blast radius; `atomic-write.ts` manages OS file replacement).
2. **Open/Closed Principle (OCP)**: Adding new LLM providers or frame handlers requires adding a `Provider` implementation or router handler without altering `turn/` or `server/` orchestration.
3. **Liskov Substitution Principle (LSP)**: `AnthropicProvider`, `OpenAICompatibleProvider`, `PriorityChainProvider`, `FallbackProvider`, and `RecordedProvider` all fulfill the identical `Provider` interface.
4. **Interface Segregation Principle (ISP)**: Clean, minimal contracts (`TurnDeps`, `RouterContext`, `ScopeToggleProps`, `ActionFooterProps`) avoid monolithic parameter objects.
5. **Dependency Inversion Principle (DIP)**: High-level turn and server logic depend on the `Provider` abstraction and injected `SessionStore` / `Journal`, wired at the composition root (`createDaemon` / `cli.ts`) and reconfigurable at runtime via `config.set`.

---

## 4. Intentional Design Trade-offs & TODOs

1. **Pure Algorithmic Modules**: `patcher/` and `classifier/` remain pure function pipelines for immutable string and AST transformations rather than deep class hierarchies.
2. **`shouldAcceptFuzzy` Stub**: `shouldAcceptFuzzy` in `packages/frex-daemon/src/patcher/policy.ts` remains intentionally unimplemented (`TODO(human)`) pending real-world similarity threshold tuning.
3. **Bounded Static Dependency Context**: `context/` restricts BFS traversal to `MAX_IMPORT_DEPTH = 2`, `MAX_CONTEXT_FILES = 6`, and `MAX_CONTEXT_CHARS = 32000` so multi-file context fits comfortably within fast LLM context and prompt-cache budgets without scanning `node_modules`.
