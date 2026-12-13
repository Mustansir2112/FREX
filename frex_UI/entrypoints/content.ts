import ReactDOM from 'react-dom/client';
import React from 'react';
import { FrexRoot } from '@/components/FrexRoot';
import { Picker } from '@/lib/picker';
import { observePagePort, observePageToken } from '@/lib/pairing';

export default defineContentScript({
  // Localhost only. FREX has no business running on sites the developer did
  // not start themselves — see docs/01-HLD.md §1 (non-goals).
  matches: ['*://localhost/*', '*://127.0.0.1/*'],
  runAt: 'document_idle',

  async main(ctx) {
    const picker = new Picker(window);

    const ui = await createShadowRootUi(ctx, {
      name: 'frex-agent-root',
      position: 'inline',
      anchor: 'body',
      append: 'last',
      onMount: (container: HTMLElement) => {
        const app = document.createElement('div');
        container.append(app);
        const root = ReactDOM.createRoot(app);
        root.render(React.createElement(FrexRoot, { picker }));
        return root;
      },
      onRemove: (root) => root?.unmount(),
    });

    ui.mount();

    // --- cursor affordance -------------------------------------------------
    let priorCursor = '';
    picker.subscribe((s) => {
      if (s.armed) {
        if (!priorCursor) priorCursor = document.documentElement.style.cursor || 'auto';
        document.documentElement.style.cursor = 'crosshair';
      } else if (priorCursor) {
        document.documentElement.style.cursor = priorCursor === 'auto' ? '' : priorCursor;
        priorCursor = '';
      }
    });

    // --- pointer tracking --------------------------------------------------
    // Passive: we never preventDefault on move, so tell the browser that and
    // keep scrolling smooth.
    ctx.addEventListener(document, 'mousemove', (e: MouseEvent) => {
      if (!picker.state.armed) return;
      picker.handlePointer(document.elementFromPoint(e.clientX, e.clientY));
    }, { passive: true, capture: true });

    // --- selection ---------------------------------------------------------
    // Capture phase + preventDefault so the host app's own click handlers never
    // fire. This is what lets you click a <button> in the app without
    // submitting its form or navigating away.
    ctx.addEventListener(document, 'click', (e: MouseEvent) => {
      if (!picker.state.armed) return;
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (isOwnShadowHost(hit)) return; // let our own UI handle its clicks

      e.preventDefault();
      e.stopPropagation();

      const selection = picker.commit();
      picker.disarm();
      if (!selection) return;

      // Phase 2 deliverable: prove the anchor is correct. Phase 4 sends this
      // to the daemon instead.
      console.log('[frex] selected', selection);
      window.dispatchEvent(new CustomEvent('frex:picked', { detail: selection }));
    }, { capture: true });

    // Suppress the mousedown/mouseup pair too, or a click on a <label> or a
    // drag-enabled element still triggers page behaviour before our click fires.
    for (const type of ['mousedown', 'mouseup'] as const) {
      ctx.addEventListener(document, type, (e: MouseEvent) => {
        if (!picker.state.armed) return;
        if (isOwnShadowHost(document.elementFromPoint(e.clientX, e.clientY))) return;
        e.preventDefault();
        e.stopPropagation();
      }, { capture: true });
    }

    // --- keyboard ----------------------------------------------------------
    ctx.addEventListener(document, 'keydown', (e: KeyboardEvent) => {
      // Local hotkey as well as the browser command, so it still works on
      // pages where the command did not register.
      if ((e.key.toLowerCase() === 'f' || e.code === 'KeyF') && e.ctrlKey && e.shiftKey) {
        e.preventDefault();
        picker.toggle();
        return;
      }
      if (picker.handleKey(e.key)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, { capture: true });

    // --- pairing -----------------------------------------------------------
    // The Vite plugin injects <meta name="frex-port"> (no secret in page DOM).
    // Hand { port, pageOrigin } to the background worker so IT can fetch the
    // token via the chrome-extension://-Origin-gated /__frex/pair endpoint.
    const stopPortObserver = observePagePort((port) => {
      void browser.runtime.sendMessage({
        t: 'frex:discover',
        port,
        pageOrigin: window.location.origin,
      });
    });
    const stopTokenObserver = observePageToken((token) => {
      void browser.runtime.sendMessage({ t: 'frex:pair', token });
    });
    ctx.onInvalidated(() => {
      stopPortObserver();
      stopTokenObserver();
    });

    // Announce this tab so daemon frames can be routed back to it, and pick up
    // the current connection status (the worker may have been alive already).
    void browser.runtime
      .sendMessage({ t: 'frex:hello-tab' })
      .then((res: { status?: string; detail?: string } | undefined) => {
        if (res?.status) relayStatus(res.status, res.detail);
      })
      .catch(() => {});

    // --- messages from the background worker -------------------------------
    browser.runtime.onMessage.addListener((msg: any) => {
      switch (msg?.t) {
        case 'frex:toggle':
          picker.toggle();
          break;
        case 'frex:status':
          relayStatus(msg.status, msg.detail);
          break;
        case 'frex:frame':
          window.dispatchEvent(new CustomEvent('frex:frame', { detail: msg.frame }));
          break;
      }
    });
  },
});

function relayStatus(status: string, detail?: string): void {
  window.dispatchEvent(new CustomEvent('frex:status', { detail: { status, detail } }));
}

function isOwnShadowHost(el: Element | null): boolean {
  return el?.tagName?.toLowerCase() === 'frex-agent-root';
}
