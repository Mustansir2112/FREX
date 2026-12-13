/**
 * A provider that replays canned responses.
 *
 * This exists so the whole turn pipeline can be tested without an API key and
 * without spending tokens. Without it, end-to-end tests cost money and are
 * non-deterministic, which means they stop being run — see docs/02-LLD.md §13.
 */
import { stripLineNumbers } from '../composer.js';
import {
  allowedFilesFromBlocks,
  EMPTY_USAGE,
  ProviderError,
  toPatch,
  type PatchRequest,
  type Provider,
  type ProviderResult,
  type StreamHandlers,
} from './types.js';

export type Recording =
  | { toolInput: unknown; deltas?: string[] }
  | { throws: string; retryable?: boolean };

export class RecordedProvider implements Provider {
  readonly name = 'recorded';
  /** Requests this provider was called with — lets tests assert on prompt shape. */
  readonly calls: PatchRequest[] = [];
  private queue: Recording[];

  constructor(recordings: Recording[]) {
    this.queue = [...recordings];
  }

  async proposePatch(req: PatchRequest, handlers: StreamHandlers = {}): Promise<ProviderResult> {
    this.calls.push(req);
    const next = this.queue.shift();
    if (!next) throw new ProviderError('recorded provider exhausted', false);

    if ('throws' in next) {
      throw new ProviderError(next.throws, next.retryable ?? false);
    }

    for (const d of next.deltas ?? []) handlers.onDelta?.(d);

    const targetFile = /<file path="([^"]+)">/.exec(req.blocks.fileBlock)?.[1] ?? '';
    const allowed = req.allowedFiles ? new Set(req.allowedFiles) : allowedFilesFromBlocks(req.blocks);
    const result = toPatch(
      next.toolInput,
      targetFile,
      stripLineNumbers,
      allowed.size > 1 ? allowed : undefined,
    );
    if ('error' in result) throw new ProviderError(`invalid patch: ${result.error}`, true);

    return {
      patch: result.patch,
      usage: { ...EMPTY_USAGE, inputTokens: 100, outputTokens: 50 },
      history: [...(req.history as unknown[]), { role: 'assistant', content: 'recorded' }],
    };
  }
}
