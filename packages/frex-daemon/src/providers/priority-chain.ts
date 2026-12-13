/**
 * Priority-based fallback chaining provider.
 * Sequentially executes configured providers in user-specified priority order
 * (claude -> gemini -> openai -> groq).
 * Automatically fails over on retryable failures (429 rate limits, 401/403
 * auth/quota errors, 5xx outages, network timeouts).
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
      // When failing over to a secondary provider (i > 0), omit prior
      // provider-specific tool/message history so the secondary provider receives
      // a fresh self-contained prompt rather than incompatible tool schemas.
      const patchReq: PatchRequest = {
        ...req,
        model,
        history: i > 0 ? [] : req.history,
      };

      try {
        return await current.provider.proposePatch(patchReq, handlers);
      } catch (err) {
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
