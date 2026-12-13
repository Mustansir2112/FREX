/**
 * Storage and synchronization bridge for user BYOK settings and provider priority chain.
 * Persists in chrome.storage.local and synchronizes with the daemon over WebSocket.
 */
import { DEFAULT_PROVIDERS, type FrexRuntimeConfig } from 'frex-shared';

const STORAGE_KEY = 'frex:settings';

export async function loadSettings(): Promise<FrexRuntimeConfig> {
  try {
    const res = await browser.storage.local.get(STORAGE_KEY);
    const stored = res[STORAGE_KEY] as FrexRuntimeConfig | undefined;
    if (stored && Array.isArray(stored.providers)) {
      // Merge with DEFAULT_PROVIDERS (Claude -> Gemini -> GPT -> Groq)
      // Models are strictly non-editable presets
      const mergedProviders = DEFAULT_PROVIDERS.map((def) => {
        const found = stored.providers.find((p) => p.id === def.id);
        return {
          id: def.id,
          name: def.name,
          enabled: found ? found.enabled : def.enabled,
          priority: found?.priority ?? def.priority,
          apiKey: found?.apiKey || '',
          model: def.model,
        };
      }).sort((a, b) => a.priority - b.priority);

      return {
        providers: mergedProviders,
        effort: stored.effort || 'high',
      };
    }
  } catch (err) {
    console.warn('[frex] failed to read settings from storage', err);
  }

  return {
    providers: DEFAULT_PROVIDERS,
    effort: 'high',
  };
}

export async function saveSettings(config: FrexRuntimeConfig): Promise<boolean> {
  // Enforce locked models on save as well
  const sanitized: FrexRuntimeConfig = {
    ...config,
    providers: config.providers
      .filter((p) => DEFAULT_PROVIDERS.some((d) => d.id === p.id))
      .map((p) => {
        const def = DEFAULT_PROVIDERS.find((d) => d.id === p.id);
        return {
          ...p,
          model: def ? def.model : p.model,
        };
      }),
  };

  await browser.storage.local.set({ [STORAGE_KEY]: sanitized });
  return syncSettingsToDaemon(sanitized);
}

export async function syncSettingsToDaemon(config: FrexRuntimeConfig): Promise<boolean> {
  try {
    const res = (await browser.runtime.sendMessage({
      t: 'frex:send',
      frame: {
        t: 'config.set',
        config,
      },
    })) as { ok?: boolean } | undefined;
    return res?.ok === true;
  } catch (err) {
    console.warn('[frex] failed to sync settings to daemon over WebSocket', err);
    return false;
  }
}
