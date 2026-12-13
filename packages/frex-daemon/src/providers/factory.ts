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

const ALLOWED_PROVIDER_HOSTS = new Set([
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'api.openai.com',
  'api.groq.com',
]);

/** Restrict custom baseURL overrides to official provider HTTPS hosts or loopback. */
function sanitizeBaseUrl(raw: string | undefined, fallback: string): string {
  if (!raw || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:' && ALLOWED_PROVIDER_HOSTS.has(host)) {
      return parsed.toString().replace(/\/+$/, '');
    }
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (host === 'localhost' || host === '127.0.0.1' || host === '::1')
    ) {
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // invalid URL -> fall back safely
  }
  return fallback;
}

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
          baseURL: sanitizeBaseUrl(cfg.baseURL, 'https://api.anthropic.com'),
          defaultModel: model,
        });
        break;

      case 'gemini':
        provider = new OpenAICompatibleProvider({
          name: 'gemini',
          apiKey: key,
          baseURL: sanitizeBaseUrl(
            cfg.baseURL,
            'https://generativelanguage.googleapis.com/v1beta/openai',
          ),
          defaultModel: model,
        });
        break;

      case 'openai':
        provider = new OpenAICompatibleProvider({
          name: 'openai',
          apiKey: key,
          baseURL: sanitizeBaseUrl(cfg.baseURL, 'https://api.openai.com/v1'),
          defaultModel: model,
        });
        break;

      case 'groq':
        provider = new OpenAICompatibleProvider({
          name: 'groq',
          apiKey: key,
          baseURL: sanitizeBaseUrl(cfg.baseURL, 'https://api.groq.com/openai/v1'),
          defaultModel: model,
        });
        break;

      default:
        continue;
    }

    entries.push({
      provider,
      model,
    });
  }

  return new PriorityChainProvider(entries);
}
