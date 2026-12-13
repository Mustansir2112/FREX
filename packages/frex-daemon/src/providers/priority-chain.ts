/**
 * Priority-based fallback chaining provider.
 * Sequentially executes configured providers in user-specified priority order
 * (claude -> gemini -> openai -> groq).
 * Automatically fails over on retryable failures (429 rate limits, 401/403
 * auth/quota errors, 5xx outages, network timeouts).
 */
import {
  ProviderError,
  type CanonicalTurn,
  type PatchRequest,
  type Provider,
  type ProviderResult,
  type StreamHandlers,
} from './types.js';

export type ChainEntry = {
  provider: Provider;
  model: string;
};

function formatCanonicalTurns(turns: CanonicalTurn[]): string {
  const lines = turns.map(
    (t, idx) => `${idx + 1}. "${t.prompt}" -> ${t.kind} (${t.files.join(', ') || 'none'}): ${t.rationale}`,
  );
  return `\n\n<prior_turns_summary>\nPrevious turns in this session (translated cleanly across providers):\n${lines.join('\n')}\n</prior_turns_summary>`;
}

export class PriorityChainProvider implements Provider {
  readonly name: string;
  readonly entries: readonly ChainEntry[];
  private lastSucceededProvider: string | null = null;

  constructor(entries: ChainEntry[]) {
    this.entries = entries;
    this.name = entries.length > 0 ? entries.map((e) => e.provider.name).join('->') : 'none';
  }

  async proposePatch(req: PatchRequest, handlers: StreamHandlers = {}): Promise<ProviderResult> {
    if (this.entries.length === 0) {
      throw new ProviderError(
        'No AI providers configured. Open FREX Settings (⚙️) to add an API key.',
        false,
      );
    }

    const errors: string[] = [];

    for (let i = 0; i < this.entries.length; i++) {
      const current = this.entries[i]!;
      const model = current.model || req.model;
      const switchedProvider =
        i > 0 || (this.lastSucceededProvider !== null && this.lastSucceededProvider !== current.provider.name);

      // When failing over or switching providers, clear provider-specific tool history
      // and inject the canonical cross-provider turn summary so refinements keep full context.
      const canonicalSuffix =
        switchedProvider && req.canonicalHistory && req.canonicalHistory.length > 0
          ? formatCanonicalTurns(req.canonicalHistory)
          : '';
      const patchReq: PatchRequest = {
        ...req,
        model,
        history: switchedProvider ? [] : req.history,
        blocks: canonicalSuffix
          ? { ...req.blocks, turnBlock: `${req.blocks.turnBlock}${canonicalSuffix}` }
          : req.blocks,
      };

      try {
        const res = await current.provider.proposePatch(patchReq, handlers);
        this.lastSucceededProvider = current.provider.name;
        return res;
      } catch (err) {
        if (req.signal?.aborted) {
          throw err instanceof Error ? err : new ProviderError(String(err), false);
        }
        const msg = err instanceof Error ? err.message : String(err);
        const retryable = err instanceof ProviderError ? err.retryable : true;
        errors.push(`[${current.provider.name} (${model})]: ${msg}`);

        if (!retryable) {
          if (err instanceof ProviderError) throw err;
          throw new ProviderError(msg, false);
        }

        const next = this.entries[i + 1];
        if (next) {
          console.warn(`[frex] ${current.provider.name} failed (${msg}). Falling back to ${next.provider.name}...`);
          handlers.onDelta?.(`\n[frex] ${current.provider.name} failed. Falling back to ${next.provider.name}...\n`);
          continue;
        }
        break;
      }
    }

    throw new ProviderError(
      `All configured providers failed in priority order:\n${errors.join('\n')}`,
      false,
    );
  }
}
