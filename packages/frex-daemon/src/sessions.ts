/**
 * Session state. docs/01-HLD.md §4.
 *
 * A session is one Anchor plus the multi-file context resolved for it. It
 * outlives the socket on purpose: MV3 can evict the background worker mid-turn,
 * and the reconnect path (`session.resume`) needs something to come back to.
 */
import crypto from 'node:crypto';
import type { Anchor, ProjectProfile, ScopeAvailability, Selection, SourceRange } from 'frex-shared';

export const SESSION_TTL_MS = 10 * 60 * 1000;

export type Session = {
  id: string;
  anchor: Anchor;
  selection: Selection;
  range: SourceRange;
  profile: ProjectProfile;
  /** sha1 of the primary file as read when the session opened — legacy/quick guard. */
  sourceHash: string;
  /** sha1 per tracked context file (primary, call-site, definition, styles, deps). */
  fileHashes?: Record<string, string>;
  /** Repo-relative paths loaded in this session's context. */
  contextFiles?: string[];
  /** Shared component blast-radius & instance-vs-global availability. */
  scopeInfo?: ScopeAvailability;
  createdAt: number;
  lastSeen: number;
};

export type OpenInput = Omit<Session, 'id' | 'createdAt' | 'lastSeen'>;

export class SessionStore {
  private sessions = new Map<string, Session>();
  private turnLeases = new Map<string, number>();
  /** Called when a session is dropped, so owners of per-session state (turn
   *  histories) can release it instead of leaking one entry per session. */
  private onEvict?: (id: string) => void;

  constructor(onEvict?: (id: string) => void) {
    this.onEvict = onEvict;
  }

  private drop(id: string): void {
    this.sessions.delete(id);
    this.turnLeases.delete(id);
    this.onEvict?.(id);
  }

  /** Increment and return a monotonic per-session lease for stale-turn fencing. */
  bumpLease(id: string): number {
    const next = (this.turnLeases.get(id) ?? 0) + 1;
    this.turnLeases.set(id, next);
    return next;
  }

  /** True only while this session exists and no newer turn or abort superseded `lease`. */
  isLeaseCurrent(id: string, lease: number): boolean {
    return this.sessions.has(id) && this.turnLeases.get(id) === lease;
  }

  open(input: OpenInput): Session {
    const now = Date.now();
    const session: Session = { ...input, id: crypto.randomUUID(), createdAt: now, lastSeen: now };
    this.sessions.set(session.id, session);
    this.sweep();
    return session;
  }

  get(id: string): Session | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    if (Date.now() - s.lastSeen > SESSION_TTL_MS) {
      this.drop(id);
      return null;
    }
    s.lastSeen = Date.now();
    return s;
  }

  /** Replace the resolved context after a patch moved things. */
  update(
    id: string,
    patch: Partial<Pick<Session, 'anchor' | 'range' | 'sourceHash' | 'fileHashes' | 'contextFiles' | 'scopeInfo'>>,
  ): Session | null {
    const s = this.get(id);
    if (!s) return null;
    Object.assign(s, patch);
    return s;
  }

  close(id: string): void {
    this.drop(id);
  }

  get size(): number {
    return this.sessions.size;
  }

  sweep(now = Date.now()): number {
    let removed = 0;
    for (const [id, s] of this.sessions) {
      if (now - s.lastSeen > SESSION_TTL_MS) {
        this.drop(id);
        removed++;
      }
    }
    return removed;
  }
}

export function hashSource(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex');
}
