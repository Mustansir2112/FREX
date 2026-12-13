/**
 * BYOK configuration: ~/.frex/config.json
 *
 * Keys are read here and never leave the daemon.
 * Supports multi-provider fallback: Claude -> Gemini -> GPT -> Groq -> Astra.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PROVIDERS, type FrexRuntimeConfig, type ProviderConfigEntry } from 'frex-shared';
import { frexHome } from './lockfile.js';

/** Default model on Groq. */
export const DEFAULT_MODEL = 'qwen/qwen3.8-27b';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

export type ProviderType = 'groq' | 'gemini';

export type FrexConfig = {
  provider: ProviderType;
  apiKey: string | null;
  groqApiKey: string | null;
  groqModel: string;
  geminiApiKey: string | null;
  geminiModel: string;
  model: string;
  hasFallback: boolean;
  /** low | medium | high | xhigh | max. UI diffs sit comfortably at high. */
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  runtimeConfig?: FrexRuntimeConfig;
};

export function configPath(): string {
  return path.join(frexHome(), 'config.json');
}

/**
 * Locate and parse a .env file upwards from startDir, populating process.env
 * if the key is not already defined.
 */
export function loadDotEnv(startDir: string = process.cwd()): Record<string, string> {
  const loaded: Record<string, string> = {};
  let cur = path.resolve(startDir);
  let envPath: string | null = null;

  for (let i = 0; i < 6; i++) {
    const candidate = path.join(cur, '.env');
    if (fs.existsSync(candidate)) {
      envPath = candidate;
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  if (!envPath) return loaded;

  try {
    const content = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      loaded[key] = val;
      if (process.env[key] === undefined && val.length > 0) {
        process.env[key] = val;
      }
    }
  } catch {
    // Non-fatal if .env cannot be read
  }

  return loaded;
}

export function getRuntimeConfig(env: NodeJS.ProcessEnv = process.env, projectRoot?: string): FrexRuntimeConfig {
  if (env === process.env) {
    loadDotEnv(projectRoot);
  }

  let file: Record<string, unknown> = {};
  try {
    file = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as Record<string, unknown>;
  } catch {
    // No config file is normal
  }

  const existingProviders = Array.isArray(file.providers)
    ? (file.providers as ProviderConfigEntry[])
    : null;

  const envKeys: Record<string, string | undefined> = {
    claude: env.ANTHROPIC_API_KEY || (typeof file.anthropicApiKey === 'string' ? file.anthropicApiKey : undefined),
    gemini: env.GEMINI_API_KEY || (typeof file.geminiApiKey === 'string' ? file.geminiApiKey : undefined),
    openai: env.OPENAI_API_KEY || (typeof file.openaiApiKey === 'string' ? file.openaiApiKey : undefined),
    groq: env.GROQ_API_KEY || (typeof file.groqApiKey === 'string' ? file.groqApiKey : undefined),
  };

  const providers: ProviderConfigEntry[] = DEFAULT_PROVIDERS.map((def) => {
    const match = existingProviders?.find((p) => p.id === def.id);
    const key = envKeys[def.id]?.trim() || match?.apiKey?.trim() || '';
    return {
      id: def.id,
      name: match?.name || def.name,
      enabled: match ? match.enabled : Boolean(key),
      priority: match?.priority ?? def.priority,
      apiKey: key,
      model: def.model,
      baseURL: match?.baseURL || def.baseURL,
    };
  }).sort((a, b) => a.priority - b.priority);

  const rawEffort = env.FREX_EFFORT || file.effort;
  const effort = isEffort(rawEffort) ? rawEffort : 'high';

  return {
    providers,
    effort,
  };
}

export function saveRuntimeConfig(runtime: FrexRuntimeConfig): void {
  let file: Record<string, unknown> = {};
  try {
    file = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as Record<string, unknown>;
  } catch {}

  file.providers = runtime.providers;
  if (runtime.effort) file.effort = runtime.effort;

  // Update or clear legacy top-level keys so deleted keys cannot resurrect on restart
  const groq = runtime.providers.find((p) => p.id === 'groq');
  const gemini = runtime.providers.find((p) => p.id === 'gemini');
  const claude = runtime.providers.find((p) => p.id === 'claude');
  const openai = runtime.providers.find((p) => p.id === 'openai');

  if (groq?.apiKey) file.groqApiKey = groq.apiKey; else delete file.groqApiKey;
  if (gemini?.apiKey) file.geminiApiKey = gemini.apiKey; else delete file.geminiApiKey;
  if (claude?.apiKey) file.anthropicApiKey = claude.apiKey; else delete file.anthropicApiKey;
  if (openai?.apiKey) file.openaiApiKey = openai.apiKey; else delete file.openaiApiKey;
  delete file.apiKey;

  const dir = path.dirname(configPath());
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(configPath(), JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, projectRoot?: string): FrexConfig {
  const runtime = getRuntimeConfig(env, projectRoot);

  const groq = runtime.providers.find((p) => p.id === 'groq');
  const gemini = runtime.providers.find((p) => p.id === 'gemini');

  const groqKey = groq?.apiKey || null;
  const geminiKey = gemini?.apiKey || null;
  const groqModel = env.GROQ_MODEL?.trim() || groq?.model || DEFAULT_MODEL;
  const geminiModel = env.GEMINI_MODEL?.trim() || gemini?.model || DEFAULT_GEMINI_MODEL;

  const provider: ProviderType = groqKey ? 'groq' : geminiKey ? 'gemini' : 'groq';
  const apiKey = groqKey || geminiKey || null;
  const hasFallback = Boolean(groqKey && geminiKey);
  const model = provider === 'gemini' ? geminiModel : groqModel;

  return {
    provider,
    apiKey,
    groqApiKey: groqKey,
    groqModel,
    geminiApiKey: geminiKey,
    geminiModel,
    model,
    hasFallback,
    effort: runtime.effort || 'high',
    runtimeConfig: runtime,
  };
}

function isEffort(v: unknown): v is FrexConfig['effort'] {
  return v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh' || v === 'max';
}

/** Never log a key. This is for diagnostics only. */
export function redact(key: string | null): string {
  if (!key) return '(none)';
  return `${key.slice(0, 7)}…${key.slice(-4)}`;
}
