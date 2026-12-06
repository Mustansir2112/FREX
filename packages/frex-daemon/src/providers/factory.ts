/**
 * Factory for instantiating and wiring providers based on runtime configuration.
 */
import type { ProviderConfigEntry } from 'frex-shared';
import { AnthropicProvider } from './anthropic.js';
import { OpenAICompatibleProvider } from './openai-compatible.js';
import { PriorityChainProvider, type ChainEntry } from './priority-chain.js';
import type { Provider } from './types.js';

export const FIXED_MODELS: Record<string, string> = {
  claude: 'claude-3-7-sonnet-20250219',
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o',
  groq: 'qwen/qwen3.8-27b',
};

export function createProviderChain(configs: ProviderConfigEntry[]): PriorityChainProvider {
  const active = configs
    .filter((c) => c.enabled && c.apiKey && c.apiKey.trim().length > 0)
    .sort((a, b) => a.priority - b.priority);

  const entries: ChainEntry[] = [];

  for (const cfg of active) {
    const key = cfg.apiKey.trim();
    const model = FIXED_MODELS[cfg.id] || cfg.model;
    let provider: Provider;

    switch (cfg.id) {
      case 'claude':
        provider = new AnthropicProvider({
          apiKey: key,
          baseURL: cfg.baseURL,
          defaultModel: model,
        });
        break;

      case 'gemini':
        provider = new OpenAICompatibleProvider({
          name: 'gemini',
          apiKey: key,
          baseURL: cfg.baseURL || 'https://generativelanguage.googleapis.com/v1beta/openai',
          defaultModel: model,
        });
        break;

      case 'openai':
        provider = new OpenAICompatibleProvider({
          name: 'openai',
          apiKey: key,
          baseURL: cfg.baseURL || 'https://api.openai.com/v1',
          defaultModel: model,
        });
        break;

      case 'groq':
        provider = new OpenAICompatibleProvider({
          name: 'groq',
          apiKey: key,
          baseURL: cfg.baseURL || 'https://api.groq.com/openai/v1',
          defaultModel: model,
        });
        break;

      default:
        provider = new OpenAICompatibleProvider({
          name: (cfg as any).name || (cfg as any).id,
          apiKey: key,
          baseURL: cfg.baseURL || 'https://api.openai.com/v1',
          defaultModel: model,
        });
        break;
    }

    entries.push({
      provider,
      model,
    });
  }

  return new PriorityChainProvider(entries);
}

export async function testProviderConnection(
  entry: ProviderConfigEntry,
): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const key = entry.apiKey?.trim();
  if (!key) {
    return { ok: false, message: 'API key is empty', latencyMs: 0 };
  }

  const start = Date.now();
  const model = FIXED_MODELS[entry.id] || entry.model;

  try {
    if (entry.id === 'claude') {
      const baseURL = (entry.baseURL || 'https://api.anthropic.com').replace(/\/+$/, '');
      const res = await fetch(`${baseURL}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      });

      const latencyMs = Date.now() - start;
      if (res.ok) {
        return { ok: true, message: 'Connected to Anthropic successfully', latencyMs };
      }

      const text = await res.text();
      let parsed = text;
      try {
        const json = JSON.parse(text);
        parsed = json.error?.message || json.message || text;
      } catch {}

      return { ok: false, message: `Anthropic HTTP ${res.status}: ${parsed}`, latencyMs };
    }

    let baseURL = entry.baseURL;
    if (!baseURL) {
      if (entry.id === 'gemini') baseURL = 'https://generativelanguage.googleapis.com/v1beta/openai';
      else if (entry.id === 'groq') baseURL = 'https://api.groq.com/openai/v1';
      else baseURL = 'https://api.openai.com/v1';
    }
    baseURL = baseURL.replace(/\/+$/, '');

    const res = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      }),
    });

    const latencyMs = Date.now() - start;
    if (res.ok) {
      return { ok: true, message: `Connected to ${entry.name} successfully`, latencyMs };
    }

    const text = await res.text();
    let parsed = text;
    try {
      const json = JSON.parse(text);
      parsed = json.error?.message || json.message || text;
    } catch {}

    return { ok: false, message: `${entry.name} HTTP ${res.status}: ${parsed}`, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - start;
    return { ok: false, message: (err as Error).message || String(err), latencyMs };
  }
}
