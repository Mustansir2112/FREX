# FREX Architecture & SOLID Refactoring Guide

## 1. Overview & Clean Architecture Principles

FREX (Visual-to-Code LLM Frontend Agent) bridges browser DOM inspection directly to local source file manipulation. This document outlines the SOLID refactoring structure across `packages/frex-daemon`, `frex_UI`, `packages/frex-shared`, and `packages/frex-plugin`.

```mermaid
graph TD
    subgraph Browser ["Browser World"]
        P[Target Web App + Vite] -->|data-frex-* attributes| EXT[Content Script / Shadow DOM]
        EXT -->|browser.runtime RPC| BG[Background Worker]
    end

    subgraph Transport ["Transport Layer"]
        BG -->|WebSocket ws://127.0.0.1:9999?token=...| SVR[Daemon Server Router]
        GATE[Security Gate] -->|Token & Origin Check| SVR
    end

    subgraph CoreDaemon ["Daemon Application Layer"]
        SVR --> SES[Session Handler]
        SVR --> TRN[Turn Coordinator]
        TRN --> COMP[Composer]
        TRN --> PROV[LLM Provider - Groq / Gemini]
        TRN --> PATCH[3-Tier Patcher]
        TRN --> CLAS[Route Classifier]
        TRN --> SNIFF[Project Sniffer]
        SVR --> JRN[Write Journal & Transactions]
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

#### `classifier/` (Route A vs Route B Selection)
- **`types.ts`**: Data types (`DiffFacts`, `Route`, `COSMETIC_ATTRS`).
- **`ast-diff.ts`**: Babel AST parser and structural comparator extracting changes to imports, hooks, elements, identifiers, attributes, and text nodes.
- **`policy.ts`**: Pure routing policy enforcing the asymmetry rule: Route B is always correct; only verified cosmetic edits with valid CSS declarations route to A.
- **`index.ts`**: Public module barrel.

#### `composer/` (Deterministic Prompt Assembly)
- **`contracts.ts`**: Frozen `SYSTEM_PROMPT` and `PROPOSE_PATCH_TOOL` JSON Schema definitions.
- **`line-numbers.ts`**: Numbered listing generator (`numberLines`) and prefix stripper (`stripLineNumbers`).
- **`formatters.ts`**: Deterministic XML block formatters (`buildProfileBlock`, `buildFileBlock`, `buildTurnBlock`) sorted for prefix caching.
- **`index.ts`**: `compose()` entry point.

#### `patcher/` (3-Tier Text Replacement Engine)
- **`types.ts`**: Result and edit types (`AppliedEdit`, `UnmatchedEdit`, `PatchResult`, `NormMatch`, `Window`).
- **`text-utils.ts`**: AST-free text operations (`detectEol`, `toEol`, `splitLines`, `lineSpans`, `minIndent`, `rebase`).
- **`exact.ts`**: Tier 1 exact string matcher (`occurrences`) strictly enforcing uniqueness.
- **`normalized.ts`**: Tier 2 matcher normalizing line endings and whitespace while tracking exact source byte offsets (`normalizeWithMap`, `normalizedMatch`, `reindentForTier2b`).
- **`fuzzy.ts`**: Tier 3 sliding window similarity and dynamic programming Levenshtein distance (`bestWindow`, `fuzzyScores`, `levenshtein`).
- **`policy.ts`**: Acceptance decision policy for fuzzy candidates (`shouldAcceptFuzzy`).
- **`index.ts`**: `applyEdits()` pipeline and `describeUnmatched()`.

#### `sniffer/` (Project Profile & Styling Detection)
- **`types.ts`**: Dependency and configuration constants (`UI_LIBRARIES`, `TAILWIND_V3_CONFIGS`).
- **`fs-walker.ts`**: Safe bounded directory traversal (`findCssFiles`, `readText`, `readJson`).
- **`tailwind.ts`**: Tailwind v3 config file reader and v4 `@theme` brace matching parser.
- **`engine.ts`**: Styling engine heuristic (`tailwind`, `css-modules`, `styled-components`, `vanilla`).
- **`cache.ts`**: Mtime/size file fingerprinting and in-memory profile cache.
- **`index.ts`**: `sniff()`, `sniffCached()`, and `sniffWithSources()`.

#### `journal/` (Transaction Safety & Rollback)
- **`types.ts`**: `JournalEntry`, `JournalState`, `JournalError`, `KEEP_BACKUPS`, `sha1`.
- **`atomic-write.ts`**: Staging in `.frex/tmp`, permission preservation, Windows `EPERM/EBUSY` retry loop, and `sleepSync`.
- **`log-store.ts`**: Append-only JSONL log writer and crash-tolerant parser.
- **`backups.ts`**: Original byte backup creation and backup retention garbage collector.
- **`index.ts`**: `Journal` transaction coordinator (`write`, `rollback`, `commitSession`, `revertSession`, `pending`).

#### `turn/` (Turn Execution Lifecycle)
- **`types.ts`**: `TurnOutcome`, `TurnError`, `TurnDeps`, `TurnHandlers`.
- **`history-store.ts`**: `TurnHistoryStore` class encapsulating multi-turn conversation memory and operator notes.
- **`retry.ts`**: Two-attempt execution loop with structured error feedback injection.
- **`index.ts`**: `runTurn()` coordinator.

#### `providers/` (Multi-LLM Priority Chain & BYOK Adapters)
- **`types.ts`**: Common `Provider` interface (`proposePatch`), `PatchRequest`, `ProviderResult`, and `ProviderError`.
- **`anthropic.ts`**: `AnthropicProvider` implementing Claude Messages API (`/v1/messages`) with native tool calling (`propose_patch`) and SSE stream parsing.
- **`openai-compatible.ts`**: `OpenAICompatibleProvider` unifying OpenAI, Groq, Google Gemini, and Astra / OpenRouter via standard Chat Completions tool use.
- **`priority-chain.ts`**: `PriorityChainProvider` orchestrating user-defined priority failover (`Claude -> Gemini -> GPT -> Groq -> Astra`). Intercepts 429 rate limits, 401 auth errors, and server outages to switch providers seamlessly while streaming live notifications.
- **`factory.ts`**: `createProviderChain` and `testProviderConnection` for live credential testing and instantiation.
- **`fallback.ts`**: Backward-compatible two-party fallback delegation.

#### `server/` (Network Transport & Composition Root)
- **`types.ts`**: `DaemonOptions`, `Daemon`, `Client`, `PendingPatch`.
- **`transport.ts`**: Dual IPv4/IPv6 loopback HTTP listener, WebSocketServer, and frame senders.
- **`gate.ts`**: Security verification for pairing tokens, origin, and host headers.
- **`session-handler.ts`**: `session.open` command, path jail validation, and anchor range re-anchoring.
- **`turn-handler.ts`**: Turn submission, Route A in-memory pending patch cache, and commit/revert execution.
- **`frame-router.ts`**: Client frame router mapping actions to domain handlers.
- **`index.ts`**: `createDaemon()` composition root.

---

### `frex_UI` (Chrome MV3 Extension)

#### `lib/session/` (Client State Machine)
- **`types.ts`**: `SessionState`, `SessionEvent`, `Decision`, `initialState`.
- **`predicates.ts`**: `canSubmit`, `hasPendingPreview`, `isRestorable`, `cacheHitRate`.
- **`frame-reducer.ts`**: Reducer for server-sent frames (`session.ok`, `turn.patch`, `preview.*`, etc.).
- **`action-reducer.ts`**: Reducer for user actions (`picked`, `submit`, `accept`, `reject`, `discard`, etc.).
- **`index.ts`**: Unified `reduce()` coordinator.

#### `components/command-bar/`
- **`styles.ts`**: Style constants for panels, diff rows, pills, and inputs.
- **`useDraggable.ts`**: Hook providing pointer event drag handling, boundary clamping, and `sessionStorage` persistence.
- **`DiffView.tsx`**: Line diff rendering (`EditDiff`, `DiffRow`).
- **`Pills.tsx`**: Status badges (`DiskPill`, `TierPill`, `UsagePill`).
- **`PhaseViews.tsx`**: Phase screens (`OpeningView`, `GeneratingView`, `ErrorView`, `DecisionBanner`).
- **`ActionFooter.tsx`**: Decision action buttons (`Accept`, `Reject`, `Discard`, `Refine`).

#### `components/hooks/`
- **`useExtensionBridge.ts`**: Chrome runtime messaging (`browser.runtime.sendMessage`) and custom event listeners.
- **`usePreviewApplier.ts`**: Route A scoped CSS preview injection and DOM detachment watching.

---

## 3. SOLID Compliance Summary

1. **Single Responsibility Principle (SRP)**:
   - Each module handles exactly one concern (e.g. `atomic-write.ts` handles OS file writing; `policy.ts` handles routing decisions; `DiffView.tsx` handles diff rendering).
   - Average file length reduced from 300–550 lines to 40–120 lines.
2. **Open/Closed Principle (OCP)**:
   - Command routing in `frame-router.ts` and event dispatching in `session/` use modular handler functions instead of monolithic nested switch blocks.
3. **Liskov Substitution Principle (LSP)**:
   - All `Provider` implementations (`GroqProvider`, `RecordedProvider`, `FallbackProvider`) adhere strictly to the `Provider` contract without surprising restrictions.
4. **Interface Segregation Principle (ISP)**:
   - Specific interfaces exist for each layer (`TurnDeps`, `RouterContext`, `ActionFooterProps`) rather than passing monolithic god objects.
5. **Dependency Inversion Principle (DIP)**:
   - `createDaemon` in `server/index.ts` acts as the composition root, injecting configuration, logging, sessions, and journal instances into subordinate handlers.
   - Global mutable singleton maps in `turn.ts` were replaced with the instantiable `TurnHistoryStore`.

---

## 4. Intentional Design Trade-offs & TODOs

1. **Pure Algorithmic Functions**:
   - `patcher/` and `classifier/` are implemented as pure function modules rather than complex object-oriented class hierarchies. For algorithmic pipelines that process immutable strings and ASTs, functional decomposition is cleaner, faster, and more readable than abstract classes.
2. **`shouldAcceptFuzzy` Stub**:
   - As designed in the original specification, `shouldAcceptFuzzy` in `patcher/policy.ts` is preserved as a placeholder (`TODO(human)`) until specific heuristic thresholds for fuzzy matches are established.
3. **Chrome Extension Bundle Optimization**:
   - `frex_UI` utilizes native React hooks (`useDraggable`, `useExtensionBridge`, `usePreviewApplier`) rather than external state libraries or heavy DI containers to keep the extension bundle minimal (~278 kB total).

