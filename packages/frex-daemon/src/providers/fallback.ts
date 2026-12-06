/**
 * Fallback provider: delegates to PriorityChainProvider for two-provider chains.
 * Maintained for backward compatibility.
 */
import { PriorityChainProvider } from './priority-chain.js';
import type { PatchRequest, Provider, ProviderResult, StreamHandlers } from './types.js';

export class FallbackProvider implements Provider {
  readonly name: string;
  private readonly chain: PriorityChainProvider;

  constructor(
    readonly primary: Provider,
    readonly fallback: Provider,
    readonly fallbackModel: string,
  ) {
    this.name = `${primary.name}->${fallback.name}`;
    this.chain = new PriorityChainProvider([
      { provider: primary, model: '' },
      { provider: fallback, model: fallbackModel },
    ]);
  }

  proposePatch(req: PatchRequest, handlers: StreamHandlers = {}): Promise<ProviderResult> {
    return this.chain.proposePatch(req, handlers);
  }
}
