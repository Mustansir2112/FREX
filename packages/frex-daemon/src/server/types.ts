/**
 * Daemon server contracts and type definitions.
 *
 * docs/01-HLD.md §5, docs/03-TECH-PRIMER.md §6.
 */
import type { MatchTier } from 'frex-shared';
import type { WebSocket } from 'ws';
import type { Journal } from '../journal/index.js';
import type { Provider } from '../providers/types.js';
import type { SessionStore } from '../sessions.js';

export type DaemonOptions = {
  root: string;
  port: number;
  token: string;
  /** Set false in tests to keep output quiet. */
  log?: (msg: string) => void;
  /** Absent means no API key is configured; turn.submit then reports NO_API_KEY. */
  provider?: Provider;
  model?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
};

export type Daemon = {
  start(): Promise<number>;
  stop(): Promise<void>;
  readonly port: number;
  readonly clientCount: number;
  readonly sessions: SessionStore;
  readonly journal: Journal;
};

export type Client = {
  ws: WebSocket;
  helloed: boolean;
};

export type PendingPatchFile = {
  rel: string;
  output: string;
  baseHash: string;
};

export type PendingPatch = {
  turnId: string;
  route: 'A' | 'B';
  tiers: MatchTier[];
  files: PendingPatchFile[];
};
