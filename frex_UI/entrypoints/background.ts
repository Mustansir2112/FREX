import { Transport, type TransportStatus } from '@/lib/transport';
import { DEFAULT_DAEMON_PORT, isValidPort, isValidToken } from '@/lib/pairing';
import type { ServerFrame } from 'frex-shared';

type PortSlot = {
  port: number;
  token: string;
  transport: Transport;
  status: TransportStatus;
  detail?: string;
  /** Tabs bound to this daemon port. */
  tabs: Set<number>;
  /** Correlation map: request id -> originating tab id. */
  reqToTab: Map<string, number>;
};

const TERMINAL_FRAMES = new Set([
  'session.ok',
  'turn.done',
  'turn.committed',
  'turn.reverted',
  'preview.disk',
  'error',
  'config.ok',
  'config.current',
  'echo.ok',
]);

/**
 * The background service worker owns per-port Transport connections to local
 * FREX daemons and enforces strict tab <-> project isolation.
 *
 * MV3 evicts this worker when idle, so paired credentials (`ports` map) are
 * stored per port in `browser.storage.session` (never exposed to page scripts).
 */
export default defineBackground(() => {
  const slots = new Map<number, PortSlot>();
  const tabPort = new Map<number, number>();

  const sendToTab = (tabId: number, slot: PortSlot, msg: unknown) => {
    browser.tabs.sendMessage(tabId, msg).catch(() => {
      slot.tabs.delete(tabId);
      tabPort.delete(tabId);
    });
  };

  const broadcastSlot = (slot: PortSlot, msg: unknown) => {
    for (const tabId of slot.tabs) {
      sendToTab(tabId, slot, msg);
    }
  };

  const getPortForTab = (tabId: number | undefined): number =>
    (tabId != null ? tabPort.get(tabId) : undefined) ?? DEFAULT_DAEMON_PORT;

  const ensureSlot = (port: number, token: string): PortSlot => {
    const existing = slots.get(port);
    if (existing && existing.token === token && existing.transport.status !== 'closed') {
      return existing;
    }
    if (existing) {
      existing.transport.close();
      slots.delete(port);
    }

    const tabs = existing?.tabs ?? new Set<number>();
    const slot: PortSlot = {
      port,
      token,
      transport: null as unknown as Transport,
      status: 'connecting',
      tabs,
      reqToTab: new Map(),
    };

    slot.transport = new Transport({
      port,
      token,
      onFrame: (frame: ServerFrame) => {
        const ownerTab = slot.reqToTab.get(frame.id);
        if (ownerTab != null) {
          sendToTab(ownerTab, slot, { t: 'frex:frame', frame });
          if (TERMINAL_FRAMES.has(frame.t)) {
            slot.reqToTab.delete(frame.id);
          }
        } else {
          // Daemon-initiated or post-config broadcast goes ONLY to tabs bound to this port
          broadcastSlot(slot, { t: 'frex:frame', frame });
        }

        if (frame.t === 'hello.ok') {
          void pushStoredProviderConfig(slot.transport);
        }
      },
      onStatus: (s: TransportStatus, detail?: string) => {
        slot.status = s;
        slot.detail = detail;
        broadcastSlot(slot, { t: 'frex:status', status: s, detail });
      },
    });

    // Attach any known tabs currently mapped to this port
    for (const [tid, p] of tabPort) {
      if (p === port) slot.tabs.add(tid);
    }

    slots.set(port, slot);
    slot.transport.connect();
    return slot;
  };

  async function pushStoredProviderConfig(transport: Transport): Promise<void> {
    try {
      const res = (await browser.storage.local.get('frex:settings')) as Record<string, any>;
      const stored = res['frex:settings'];
      if (
        stored &&
        Array.isArray(stored.providers) &&
        stored.providers.some((p: any) => typeof p?.apiKey === 'string' && p.apiKey.trim().length > 0)
      ) {
        transport.send({ t: 'config.set', config: stored } as any);
      }
    } catch {}
  }

  async function persistPortToken(port: number, token: string): Promise<void> {
    const { pairedPorts } = (await browser.storage.session.get('pairedPorts')) as {
      pairedPorts?: Record<string, string>;
    };
    const next = { ...(pairedPorts ?? {}), [String(port)]: token };
    await browser.storage.session.set({ pairedPorts: next });
  }

  async function pair(token: string, port = DEFAULT_DAEMON_PORT, tabId?: number): Promise<void> {
    if (!isValidToken(token) || !isValidPort(port)) return;
    await persistPortToken(port, token);
    const slot = ensureSlot(port, token);
    if (tabId != null) {
      bindTabToPort(tabId, port);
    }
  }

  function bindTabToPort(tabId: number, port: number): void {
    const prevPort = tabPort.get(tabId);
    if (prevPort != null && prevPort !== port) {
      slots.get(prevPort)?.tabs.delete(tabId);
    }
    tabPort.set(tabId, port);
    const slot = slots.get(port);
    if (slot) slot.tabs.add(tabId);
  }

  async function discoverAndPair(port: number, pageOrigin: string, tabId?: number): Promise<boolean> {
    if (!isValidPort(port)) return false;
    if (tabId != null) bindTabToPort(tabId, port);

    const existing = slots.get(port);
    if (existing && existing.transport.status !== 'closed') {
      if (tabId != null) {
        sendToTab(tabId, existing, { t: 'frex:status', status: existing.status, detail: existing.detail });
      }
      return true;
    }

    // Attempt extension-Origin authenticated pairing against Vite dev middleware
    try {
      const originUrl = new URL(pageOrigin);
      if (originUrl.protocol === 'http:' || originUrl.protocol === 'https:') {
        const res = await fetch(`${originUrl.origin}/__frex/pair`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        });
        if (res.ok) {
          const data = (await res.json()) as { token?: string; port?: number };
          if (isValidToken(data.token)) {
            await pair(data.token, isValidPort(data.port) ? data.port : port, tabId);
            return true;
          }
        }
      }
    } catch {
      // Fallback to stored session token if Vite middleware is unreachable
    }

    const { pairedPorts } = (await browser.storage.session.get('pairedPorts')) as {
      pairedPorts?: Record<string, string>;
    };
    const saved = pairedPorts?.[String(port)];
    if (isValidToken(saved)) {
      ensureSlot(port, saved);
      return true;
    }
    return false;
  }

  /** Re-establish paired daemon transports after MV3 service-worker eviction. */
  async function restore(): Promise<void> {
    const { pairedPorts, token } = (await browser.storage.session.get(['pairedPorts', 'token'])) as {
      pairedPorts?: Record<string, string>;
      token?: string;
    };
    if (pairedPorts) {
      for (const [portStr, t] of Object.entries(pairedPorts)) {
        const p = Number(portStr);
        if (isValidPort(p) && isValidToken(t)) {
          ensureSlot(p, t);
        }
      }
    } else if (isValidToken(token)) {
      ensureSlot(DEFAULT_DAEMON_PORT, token);
    }
  }

  void restore();

  browser.runtime.onMessage.addListener((msg: any, sender) => {
    const tabId = sender.tab?.id;

    switch (msg?.t) {
      case 'frex:hello-tab': {
        const port = isValidPort(msg.port) ? Number(msg.port) : getPortForTab(tabId);
        if (tabId != null) bindTabToPort(tabId, port);
        void restore().then(() => {
          const slot = slots.get(port);
          if (tabId != null && slot) {
            sendToTab(tabId, slot, { t: 'frex:status', status: slot.status, detail: slot.detail });
          }
        });
        const slot = slots.get(port);
        return Promise.resolve({ status: slot?.status ?? 'idle', detail: slot?.detail });
      }

      case 'frex:discover': {
        const port = isValidPort(msg.port) ? Number(msg.port) : DEFAULT_DAEMON_PORT;
        const pageOrigin = typeof msg.pageOrigin === 'string' ? msg.pageOrigin : '';
        return discoverAndPair(port, pageOrigin, tabId).then((ok) => ({ ok }));
      }

      case 'frex:pair':
        if (typeof msg.token === 'string') {
          const port = isValidPort(msg.port) ? Number(msg.port) : getPortForTab(tabId);
          return pair(msg.token, port, tabId).then(() => ({ ok: true }));
        }
        return Promise.resolve({ ok: false });

      case 'frex:send': {
        const port = isValidPort(msg.port) ? Number(msg.port) : getPortForTab(tabId);
        const slot = slots.get(port);
        if (!slot) return Promise.resolve({ ok: false, reason: 'not paired' });
        if (tabId != null && typeof msg.frame?.id === 'string') {
          slot.reqToTab.set(msg.frame.id, tabId);
        }
        const id = slot.transport.send(msg.frame);
        if (tabId != null && !msg.frame?.id) {
          slot.reqToTab.set(id, tabId);
        }
        return Promise.resolve({ ok: true, id });
      }

      case 'frex:status': {
        const port = getPortForTab(tabId);
        const slot = slots.get(port);
        return Promise.resolve({ status: slot?.status ?? 'idle', detail: slot?.detail });
      }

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
    const port = tabPort.get(tabId);
    tabPort.delete(tabId);
    if (port != null) {
      const slot = slots.get(port);
      if (slot) {
        slot.tabs.delete(tabId);
        for (const [reqId, owner] of slot.reqToTab) {
          if (owner === tabId) slot.reqToTab.delete(reqId);
        }
      }
    }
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
