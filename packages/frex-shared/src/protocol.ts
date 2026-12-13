/**
 * The FREX wire protocol. See docs/02-LLD.md §2.
 *
 * Both ends import these types, so a mismatch is a compile error rather than a
 * silent no-op at runtime — which is the failure mode WebSocket protocols
 * otherwise have.
 */
import type { Anchor } from './anchor.js';
import type {
  EditScope,
  Patch,
  ProjectProfile,
  ScopeAvailability,
  Selection,
  SourceRange,
} from './domain.js';

export const PROTOCOL_VERSION = 1;

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type ProviderId = 'claude' | 'gemini' | 'openai' | 'groq';

export type ProviderConfigEntry = {
  id: ProviderId;
  name: string;
  enabled: boolean;
  priority: number;
  apiKey: string;
  model: string;
  baseURL?: string;
};

export type FrexRuntimeConfig = {
  providers: ProviderConfigEntry[];
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
};

export const DEFAULT_PROVIDERS: ProviderConfigEntry[] = [
  {
    id: 'claude',
    name: 'Anthropic Claude',
    enabled: true,
    priority: 1,
    apiKey: '',
    model: 'claude-3-7-sonnet-20250219',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    enabled: true,
    priority: 2,
    apiKey: '',
    model: 'gemini-2.5-flash',
  },
  {
    id: 'openai',
    name: 'OpenAI GPT',
    enabled: true,
    priority: 3,
    apiKey: '',
    model: 'gpt-4o',
  },
  {
    id: 'groq',
    name: 'Groq',
    enabled: true,
    priority: 4,
    apiKey: '',
    model: 'qwen/qwen3.8-27b',
  },
];

export type ErrorCode =
  | 'AUTH_FAILED'
  | 'ANCHOR_NOT_FOUND'
  | 'PATCH_UNMATCHED'
  | 'LLM_FAILED'
  | 'FILE_CHANGED'
  | 'JAIL_VIOLATION'
  | 'NO_API_KEY'
  | 'PROTOCOL_MISMATCH'
  | 'BAD_REQUEST';

/**
 * How a search block was located. 1 exact, 2 normalized (line endings,
 * trailing whitespace, indentation), 3 fuzzy. Shown to the developer, because
 * a tier-3 match deserves a closer look at the diff.
 */
export type MatchTier = 1 | 2 | 3;

export type NoticeKind = 'external-edit' | 'build-error' | 'orphan-journal';

type Frame<T extends string> = { v: number; id: string; t: T };

export type ClientFrame =
  | (Frame<'hello'> & { token: string })
  | (Frame<'echo'> & { payload: string })
  | (Frame<'session.open'> & { selection: Selection })
  | (Frame<'session.resume'> & { sessionId: string })
  | (Frame<'turn.submit'> & { sessionId: string; prompt: string; scope?: EditScope })
  | (Frame<'turn.accept'> & { sessionId: string; turnId: string })
  | (Frame<'turn.reject'> & { sessionId: string; turnId: string })
  | (Frame<'turn.abort'> & { sessionId: string; turnId: string })
  | (Frame<'preview.lost'> & { sessionId: string; turnId: string })
  | (Frame<'config.set'> & { config: FrexRuntimeConfig })
  | (Frame<'config.get'> & Record<string, never>);

export type ServerFrame =
  | (Frame<'hello.ok'> & { root: string; capabilities: string[] })
  | (Frame<'echo.ok'> & { payload: string })
  | (Frame<'session.ok'> & {
      sessionId: string;
      range: SourceRange;
      profile: ProjectProfile;
      scopeInfo?: ScopeAvailability;
      contextFiles?: string[];
    })
  | (Frame<'turn.delta'> & { turnId: string; text: string })
  | (Frame<'turn.patch'> & { turnId: string; patch: Patch; route: 'A' | 'B' })
  | (Frame<'preview.css'> & { turnId: string; css: string; instanceScoped?: boolean })
  | (Frame<'preview.disk'> & { turnId: string; files: string[]; tiers: MatchTier[] })
  | (Frame<'turn.committed'> & { turnId: string; files: string[] })
  | (Frame<'turn.reverted'> & { turnId: string; files: string[] })
  | (Frame<'turn.done'> & { turnId: string; usage: Usage })
  | (Frame<'error'> & { code: ErrorCode; message: string; turnId?: string })
  | (Frame<'notice'> & { kind: NoticeKind; detail: string })
  | (Frame<'config.ok'> & { activeChain: string[]; count: number })
  | (Frame<'config.current'> & { config: FrexRuntimeConfig });

export type ClientFrameType = ClientFrame['t'];
export type ServerFrameType = ServerFrame['t'];

/** WebSocket close codes we use. 4000+ is the application-defined range. */
export const CLOSE_AUTH_FAILED = 4001;
export const CLOSE_PROTOCOL_MISMATCH = 4002;

/**
 * Narrow untrusted JSON to a ClientFrame shape.
 *
 * This is the boundary between "bytes off a socket" and "typed frame", so it
 * validates structurally rather than trusting the cast. It checks shape only;
 * per-command field validation belongs in each handler.
 */
export function isClientFrame(x: unknown): x is ClientFrame {
  if (typeof x !== 'object' || x === null) return false;
  const f = x as Record<string, unknown>;
  return typeof f.t === 'string' && typeof f.id === 'string' && typeof f.v === 'number';
}

/** Anchors are re-validated server-side; never trust the browser's copy. */
export function isAnchor(x: unknown): x is Anchor {
  if (typeof x !== 'object' || x === null) return false;
  const a = x as Record<string, unknown>;
  return (
    typeof a.id === 'string' &&
    typeof a.file === 'string' &&
    typeof a.tag === 'string' &&
    Number.isInteger(a.line) &&
    Number.isInteger(a.col)
  );
}
