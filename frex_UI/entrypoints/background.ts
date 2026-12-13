import { Transport, type TransportStatus } from '@/lib/transport';
import type { ServerFrame } from 'frex-shared';

/**
 * The background service worker owns the one connection to the daemon.
 * See docs/01-HLD.md §3 for why it lives here and not in the content script.
 *
 * MV3 evicts this worker after ~30s idle and every module-level variable dies
 * with it. So nothing durable is kept here: the token lives in
 * storage.session and is re-read on every wake.
 */
export default defineBackground(() => {
  let transport: Transport | null = null;
  let status: TransportStatus = 'idle';
  let statusDetail: string | undefined;
  /** Tabs that have announced themselves, so daemon frames reach the right one. */
  const liveTabs = new Set<number>();

  const broadcast = (msg: unknown) => {
    for (const tabId of liveTabs) {
      browser.tabs.sendMessage(tabId, msg).catch(() => liveTabs.delete(tabId));
    }
  };

  const onFrame = (frame: ServerFrame) => {
    broadcast({ t: 'frex:frame', frame });
    if (frame.t === 'hello.ok') {
      void (async () => {
        try {
          const res = (await browser.storage.local.get('frex:settings')) as Record<string, any>;
          const stored = res['frex:settings'];
          if (
            stored &&
            Array.isArray(stored.providers) &&
            stored.providers.some((p: any) => typeof p?.apiKey === 'string' && p.apiKey.trim().length > 0)
          ) {
            transport?.send({ t: 'config.set', config: stored } as any);
          }
        } catch {}
      })();
    }
  };

  const onStatus = (s: TransportStatus, detail?: string) => {
    status = s;
    statusDetail = detail;
    broadcast({ t: 'frex:status', status: s, detail });
  };

  async function pair(token: string): Promise<void> {
    const stored = await browser.storage.session.get('token');
    if (stored.token === token && transport && transport.status !== 'closed') return;

    await browser.storage.session.set({ token });
    transport?.close();
    transport = new Transport({ token, onFrame, onStatus });
    transport.connect();
  }

  /** Re-establish after a service-worker eviction. */
  async function restore(): Promise<void> {
    if (transport) return;
    const { token } = await browser.storage.session.get('token');
    if (typeof token === 'string' && token.length > 0) {
      transport = new Transport({ token, onFrame, onStatus });
      transport.connect();
    }
  }

  void restore();

  browser.runtime.onMessage.addListener((msg: any, sender) => {
    const tabId = sender.tab?.id;

    switch (msg?.t) {
      case 'frex:hello-tab':
        if (tabId != null) liveTabs.add(tabId);
        void restore();
        return Promise.resolve({ status, detail: statusDetail });

      case 'frex:pair':
        if (typeof msg.token === 'string') {
          return pair(msg.token).then(() => ({ ok: true }));
        }
        return Promise.resolve({ ok: false });

      case 'frex:send':
        if (!transport) return Promise.resolve({ ok: false, reason: 'not paired' });
        return Promise.resolve({ ok: true, id: transport.send(msg.frame) });

      case 'frex:status':
        return Promise.resolve({ status, detail: statusDetail });

      // A Route B write can trigger a full page reload, which destroys the
      // content script and the only UI able to accept or reject that preview.
      // Park the pending proposal per tab in session storage (cleared when the
      // browser closes, never visible to the page) and hand it back on reload.
      case 'frex:persist': {
        if (tabId == null) return Promise.resolve({ ok: false });
        const key = `pending:${tabId}`;
        return (msg.state ? browser.storage.session.set({ [key]: msg.state }) : browser.storage.session.remove(key)).then(
          () => ({ ok: true }),
        );
      }

      case 'frex:restore': {
        if (tabId == null) return Promise.resolve({ state: null });
        const key = `pending:${tabId}`;
        return browser.storage.session.get(key).then((r) => ({ state: r[key] ?? null }));
      }

      default:
        return undefined;
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    liveTabs.delete(tabId);
    void browser.storage.session.remove(`pending:${tabId}`);
  });

  const toggleActiveTab = async () => {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id == null) return;
    try {
      await browser.tabs.sendMessage(tab.id, { t: 'frex:toggle' });
    } catch {
      // No content script here — FREX only injects on localhost.
    }
  };

  browser.action.onClicked.addListener(toggleActiveTab);
  browser.commands?.onCommand.addListener((command) => {
    if (command === 'toggle-picker') void toggleActiveTab();
  });
});
