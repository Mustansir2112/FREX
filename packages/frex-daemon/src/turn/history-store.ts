/**
 * In-memory multi-turn session history and operator notes store.
 */
import type { SessionMemory } from './types.js';

export class TurnHistoryStore {
  private readonly memory = new Map<string, SessionMemory>();
  private readonly notes = new Map<string, string[]>();

  getMemory(sessionId: string): SessionMemory | undefined {
    return this.memory.get(sessionId);
  }

  setMemory(sessionId: string, mem: SessionMemory): void {
    this.memory.set(sessionId, mem);
  }

  getNotes(sessionId: string): string[] {
    return this.notes.get(sessionId) ?? [];
  }

  noteForNextTurn(sessionId: string, note: string): void {
    const list = this.notes.get(sessionId) ?? [];
    list.push(note);
    this.notes.set(sessionId, list);
  }

  clearNotes(sessionId: string): void {
    this.notes.delete(sessionId);
  }

  clearHistory(sessionId: string): void {
    this.memory.delete(sessionId);
    this.notes.delete(sessionId);
  }

  size(): number {
    return this.memory.size;
  }
}

/** Global default store for backward compatibility. */
export const defaultHistoryStore = new TurnHistoryStore();
