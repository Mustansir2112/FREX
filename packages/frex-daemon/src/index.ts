export { loadConfig, loadDotEnv, configPath, redact, DEFAULT_MODEL, DEFAULT_GEMINI_MODEL, type FrexConfig } from './config.js';
export { compose, buildProfileBlock, buildFileBlock, buildTurnBlock, stripLineNumbers,
  SYSTEM_PROMPT, PROPOSE_PATCH_TOOL, type ComposedBlocks, type ComposeInput } from './composer.js';
export { runTurn, clearHistory, historySize, TurnError, type TurnOutcome, type TurnDeps } from './turn.js';
export { GroqProvider, buildMessages } from './providers/groq.js';
export { FallbackProvider } from './providers/fallback.js';
export { RecordedProvider, type Recording } from './providers/recorded.js';
export { AnthropicProvider, buildAnthropicMessages } from './providers/anthropic.js';
export { OpenAICompatibleProvider, buildOpenAIMessages } from './providers/openai-compatible.js';
export { PriorityChainProvider, type ChainEntry } from './providers/priority-chain.js';
export { DemoProvider } from './providers/demo.js';
export { createProviderChain } from './providers/factory.js';
export { buildComponentContext, findComponentUsages, resolveComponentDefinition, type ComponentContext } from './context/index.js';
export { ProviderError, toPatch, EMPTY_USAGE, type CanonicalTurn, type Provider, type PatchRequest } from './providers/types.js';
export { createDaemon, newId, type Daemon, type DaemonOptions } from './server.js';
export { mintToken, checkToken, checkOrigin, checkHost, gate, type GateResult } from './security.js';
export { jail, isInsideJail, JailViolation, ALLOWED_EXTENSIONS } from './fsjail.js';
export { resolve, reanchor, type ResolveResult, type ResolveTier, type ResolveMethod, type ResolveConfidence } from './resolver.js';
export {
  sniff,
  sniffWithSources,
  sniffCached,
  clearProfileCache,
  siblingStyles,
  extractThemeBlocks,
  type SniffOptions,
} from './sniffer.js';
export { SessionStore, hashSource, SESSION_TTL_MS, type Session } from './sessions.js';
export { classify, classifyMultiFile, diffFacts, COSMETIC_ATTRS, type DiffFacts, type Route } from './classifier.js';
export {
  writeLock,
  readLock,
  removeLock,
  isStale,
  lockPath,
  frexHome,
  type LockData,
} from './lockfile.js';
export {
  applyEdits,
  applyMultiFileEdits,
  validatePatchedSyntax,
  shouldAcceptFuzzy,
  fuzzyScores,
  normalizeWithMap,
  levenshtein,
  detectEol,
  describeUnmatched,
  FUZZY_MIN_LINES,
  FUZZY_MAX_CHARS,
  FUZZY_PREFILTER,
  type PatchResult,
  type AppliedEdit,
  type UnmatchedEdit,
} from './patcher.js';
export { Journal, JournalError, sha1, KEEP_BACKUPS, type JournalEntry, type JournalState } from './journal.js';
export { noteForNextTurn } from './turn.js';
