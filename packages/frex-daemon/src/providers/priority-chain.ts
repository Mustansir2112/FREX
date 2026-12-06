/**
 * Priority-based fallback chaining provider.
 * Sequentially executes configured providers in user-specified priority order
 * (e.g. claude -> gemini -> openai -> groq -> astra).
 * Automatically fails over on rate limits (429), auth/quota errors (401/403),
 * server outages (5xx), or network issues.
 */
import {
  ProviderError,
  type PatchRequest,
  type Provider,
  type ProviderResult,
  type StreamHandlers,
} from './types.js';

export type ChainEntry = {
  provider: Provider;
  model: string;
};

export class PriorityChainProvider implements Provider {
  readonly name: string;
  readonly entries: readonly ChainEntry[];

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
      const patchReq: PatchRequest = {
        ...req,
        model,
      };

      try {
        return await current.provider.proposePatch(patchReq, handlers);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const retryable = err instanceof ProviderError ? err.retryable : true;
        errors.push(`[${current.provider.name} (${model})]: ${msg}`);

        const next = this.entries[i + 1];
        if (next && retryable) {
          console.warn(`[frex] ${current.provider.name} failed (${msg}). Falling back to ${next.provider.name}...`);
          handlers.onDelta?.(`\n[frex] ${current.provider.name} failed. Falling back to ${next.provider.name}...\n`);
          continue;
        }

        if (!next) {
          break;
        }
      }
    }

    throw new ProviderError(
      `All configured providers failed in priority order:\n${errors.join('\n')}`,
      false,
    );
  }
}

