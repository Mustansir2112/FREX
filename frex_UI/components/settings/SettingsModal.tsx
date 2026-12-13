/**
 * In-browser settings modal for managing API keys and the provider priority chain.
 * Persists directly to chrome.storage.local and synchronizes with the daemon.
 */
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PROVIDERS,
  type FrexRuntimeConfig,
  type ProviderConfigEntry,
  type ProviderId,
} from 'frex-shared';
import { loadSettings, saveSettings } from '@/lib/settings-storage';

type Props = {
  isOpen: boolean;
  onClose: () => void;
};

export function SettingsModal({ isOpen, onClose }: Props) {
  const [config, setConfig] = useState<FrexRuntimeConfig>({
    providers: DEFAULT_PROVIDERS,
    effort: 'high',
  });
  const [showKeys, setShowKeys] = useState<Record<string, boolean>>({});
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      void (async () => {
        const loaded = await loadSettings();
        setConfig(loaded);
        setSaveStatus(null);
      })();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const toggleShowKey = (id: string) => {
    setShowKeys((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const updateProvider = (id: ProviderId, partial: Partial<ProviderConfigEntry>) => {
    setConfig((prev) => ({
      ...prev,
      providers: prev.providers.map((p) => (p.id === id ? { ...p, ...partial } : p)),
    }));
  };

  const movePriority = (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= config.providers.length) return;

    const list = [...config.providers];
    const temp = list[index]!;
    list[index] = list[targetIndex]!;
    list[targetIndex] = temp;

    // Recalculate priority ranks
    const reordered = list.map((p, idx) => ({ ...p, priority: idx + 1 }));
    setConfig((prev) => ({ ...prev, providers: reordered }));
  };

  const onSave = async () => {
    const synced = await saveSettings(config);
    setSaveStatus(
      synced
        ? 'Settings saved & applied to daemon!'
        : 'Saved locally (pair with daemon to apply live)',
    );
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      setSaveStatus(null);
      onClose();
    }, 1000);
  };

  const onReset = () => {
    setConfig({
      providers: DEFAULT_PROVIDERS,
      effort: 'high',
    });
  };

  return (
    <div
      style={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div style={styles.modal} onKeyDown={(e) => e.stopPropagation()}>
        {/* Header */}
        <div style={styles.header}>
          <div>
            <h2 style={styles.title}>⚙️ FREX AI Providers & API Keys</h2>
            <p style={styles.subtitle}>
              Configure your keys directly in the browser. Requests fail over automatically in priority order.
            </p>
          </div>
          <button style={styles.closeBtn} onClick={onClose} aria-label="Close settings">
            ×
          </button>
        </div>

        {/* Priority Chain Notice */}
        <div style={styles.chainBanner}>
          <strong style={{ color: '#38bdf8' }}>Failover Chain:</strong>{' '}
          {config.providers
            .filter((p) => p.enabled)
            .map((p) => p.name)
            .join(' ➔ ') || '(no providers enabled)'}
          <div style={{ fontSize: 11, opacity: 0.75, marginTop: 4 }}>
            If a provider hits rate limits (429) or is unavailable, FREX automatically switches to the next provider in real time.
          </div>
        </div>

        {/* Providers List */}
        <div style={styles.providerList}>
          {config.providers.map((p, index) => {
            const isVisible = Boolean(showKeys[p.id]);

            return (
              <div
                key={p.id}
                style={{
                  ...styles.card,
                  borderColor: p.enabled ? 'rgba(59, 130, 246, 0.4)' : 'rgba(255, 255, 255, 0.08)',
                  opacity: p.enabled ? 1 : 0.65,
                }}
              >
                {/* Card Header */}
                <div style={styles.cardHeader}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={styles.priorityBadge}>#{index + 1}</span>
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => movePriority(index, 'up')}
                      style={styles.arrowBtn}
                      title="Move up in priority"
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      disabled={index === config.providers.length - 1}
                      onClick={() => movePriority(index, 'down')}
                      style={styles.arrowBtn}
                      title="Move down in priority"
                    >
                      ▼
                    </button>
                    <strong style={{ fontSize: 14, color: '#f8fafc' }}>{p.name}</strong>
                    {/* Non-editable locked model badge */}
                    <span style={styles.modelBadge} title="Model is fixed for optimal performance">
                      {p.model}
                    </span>
                  </div>

                  <label style={styles.switchLabel}>
                    <input
                      type="checkbox"
                      checked={p.enabled}
                      onChange={(e) => updateProvider(p.id, { enabled: e.target.checked })}
                      style={{ cursor: 'pointer' }}
                    />
                    <span>{p.enabled ? 'Enabled' : 'Disabled'}</span>
                  </label>
                </div>

                {/* API Key Input */}
                <div style={styles.fieldRow}>
                  <label style={styles.label}>API Key</label>
                  <div style={styles.inputWrapper}>
                    <input
                      type={isVisible ? 'text' : 'password'}
                      placeholder={`Enter ${p.name} API Key`}
                      value={p.apiKey}
                      onChange={(e) => updateProvider(p.id, { apiKey: e.target.value })}
                      style={styles.input}
                    />
                    <button
                      type="button"
                      style={styles.eyeBtn}
                      onClick={() => toggleShowKey(p.id)}
                      title={isVisible ? 'Hide API key' : 'Show API key'}
                    >
                      {isVisible ? '🙈' : '👁️'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div style={styles.footer}>
          <button type="button" onClick={onReset} style={styles.ghostBtn}>
            Reset to Defaults
          </button>
          <div style={{ flex: 1 }} />
          {saveStatus && <span style={styles.saveNotice}>{saveStatus}</span>}
          <button type="button" onClick={onClose} style={styles.secondaryBtn}>
            Cancel
          </button>
          <button type="button" onClick={onSave} style={styles.primaryBtn}>
            Save & Apply
          </button>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    backdropFilter: 'blur(4px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2147483647,
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  },
  modal: {
    width: '90%',
    maxWidth: 640,
    maxHeight: '90vh',
    backgroundColor: '#0f172a',
    borderRadius: 12,
    border: '1px solid rgba(255, 255, 255, 0.15)',
    boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.8)',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    color: '#e2e8f0',
  },
  header: {
    padding: '16px 20px',
    borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  title: {
    margin: 0,
    fontSize: 17,
    fontWeight: 600,
    color: '#f8fafc',
  },
  subtitle: {
    margin: '4px 0 0 0',
    fontSize: 12,
    opacity: 0.7,
  },
  closeBtn: {
    background: 'none',
    border: 'none',
    color: '#94a3b8',
    fontSize: 22,
    cursor: 'pointer',
    padding: '0 6px',
    lineHeight: 1,
  },
  chainBanner: {
    padding: '10px 20px',
    background: 'rgba(56, 189, 248, 0.08)',
    borderBottom: '1px solid rgba(56, 189, 248, 0.2)',
    fontSize: 12,
  },
  providerList: {
    padding: '16px 20px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    flex: 1,
  },
  card: {
    backgroundColor: '#1e293b',
    borderRadius: 8,
    border: '1px solid rgba(255, 255, 255, 0.1)',
    padding: '12px 14px',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    transition: 'border-color 0.15s, opacity 0.15s',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  priorityBadge: {
    backgroundColor: '#334155',
    color: '#38bdf8',
    padding: '2px 7px',
    borderRadius: 4,
    fontSize: 11,
    fontWeight: 700,
  },
  arrowBtn: {
    background: 'rgba(255, 255, 255, 0.08)',
    border: 'none',
    color: '#cbd5e1',
    borderRadius: 3,
    padding: '2px 5px',
    fontSize: 10,
    cursor: 'pointer',
  },
  modelBadge: {
    backgroundColor: 'rgba(148, 163, 184, 0.12)',
    color: '#94a3b8',
    border: '1px solid rgba(148, 163, 184, 0.2)',
    padding: '2px 8px',
    borderRadius: 4,
    fontSize: 11,
    fontFamily: 'monospace',
    userSelect: 'none',
  },
  switchLabel: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 12,
    cursor: 'pointer',
    opacity: 0.9,
  },
  fieldRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  label: {
    fontSize: 11,
    fontWeight: 500,
    opacity: 0.75,
  },
  inputWrapper: {
    display: 'flex',
    alignItems: 'center',
    position: 'relative',
  },
  input: {
    width: '100%',
    padding: '7px 10px',
    borderRadius: 5,
    border: '1px solid rgba(255, 255, 255, 0.15)',
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
    color: '#f8fafc',
    fontSize: 12,
    boxSizing: 'border-box',
    fontFamily: 'monospace',
  },
  eyeBtn: {
    position: 'absolute',
    right: 6,
    background: 'none',
    border: 'none',
    cursor: 'pointer',
    fontSize: 13,
    padding: 2,
    opacity: 0.7,
  },
  footer: {
    padding: '12px 20px',
    borderTop: '1px solid rgba(255, 255, 255, 0.1)',
    backgroundColor: '#0b1120',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
  },
  ghostBtn: {
    background: 'none',
    border: 'none',
    color: '#94a3b8',
    fontSize: 12,
    cursor: 'pointer',
    padding: '4px 8px',
  },
  saveNotice: {
    fontSize: 12,
    color: '#4ade80',
    marginRight: 8,
  },
  secondaryBtn: {
    padding: '6px 14px',
    borderRadius: 6,
    border: '1px solid rgba(255, 255, 255, 0.15)',
    backgroundColor: 'transparent',
    color: '#e2e8f0',
    fontSize: 12,
    cursor: 'pointer',
  },
  primaryBtn: {
    padding: '6px 16px',
    borderRadius: 6,
    border: 'none',
    backgroundColor: '#3b82f6',
    color: '#ffffff',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
  },
};
