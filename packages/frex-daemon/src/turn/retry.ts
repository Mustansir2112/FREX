/**
 * LLM retry policy with structured feedback injection.
 */
import type { Patch } from 'frex-shared';
import type { ComposedBlocks } from '../composer/index.js';
import { ProviderError, type CanonicalTurn, type History, type ProviderResult } from '../providers/types.js';
import { TurnError, type TurnDeps, type TurnHandlers } from './types.js';

export class ApplyFailure extends Error {}

/**
 * Executes a patch proposal attempt with up to 2 tries.
 *
 * The second try injects the first failure into the (uncached) turn block as
 * feedback, keeping the prompt cache prefix warm.
 */
export async function callWithRetry(
  deps: TurnDeps,
  blocks: ComposedBlocks,
  history: History,
  check: (patch: Patch) => string | null,
  handlers: TurnHandlers,
  signal?: AbortSignal,
  allowedFiles?: string[],
  canonicalHistory?: CanonicalTurn[],
): Promise<ProviderResult> {
  const attempt = async (feedback?: string): Promise<ProviderResult> => {
    if (signal?.aborted) {
      throw new TurnError('turn aborted by newer request', 'LLM_FAILED');
    }
    const b = feedback
      ? {
          ...blocks,
          turnBlock: `${blocks.turnBlock}\n\n<previous_attempt_failed>\n${feedback}\n</previous_attempt_failed>`,
        }
      : blocks;
    const res = await deps.provider.proposePatch(
      {
        blocks: b,
        history,
        canonicalHistory,
        model: deps.model,
        effort: deps.effort,
        signal,
        allowedFiles,
      },
      handlers,
    );
    if (signal?.aborted) {
      throw new TurnError('turn aborted by newer request', 'LLM_FAILED');
    }
    const problem = check(res.patch);
    if (problem) throw new ApplyFailure(problem);
    return res;
  };

  let feedback: string;
  try {
    return await attempt();
  } catch (err) {
    if (err instanceof ApplyFailure) {
      feedback = err.message;
    } else if (err instanceof ProviderError && err.retryable) {
      feedback = err.message;
    } else {
      throw new TurnError(err instanceof Error ? err.message : String(err), 'LLM_FAILED');
    }
  }

  try {
    return await attempt(feedback);
  } catch (err) {
    if (err instanceof ApplyFailure) throw new TurnError(err.message, 'PATCH_UNMATCHED');
    throw new TurnError(err instanceof Error ? err.message : String(err), 'LLM_FAILED');
  }
}
