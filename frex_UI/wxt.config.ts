import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'FREX',
    description: 'Visual-to-code agent for local React dev servers.',
    permissions: ['activeTab', 'storage', 'tabs'],
    // Declared with no default_popup on purpose. A popup and
    // action.onClicked are mutually exclusive: define one and the browser
    // opens it instead of firing the other, so the toolbar button would stop
    // toggling the picker.
    action: { default_title: 'Toggle the FREX picker (Ctrl+Shift+F)' },
    // The daemon endpoint. Both loopback spellings, because Vite binds ::1 on
    // Windows while other setups bind 127.0.0.1 — see docs/01-HLD.md §5.
    host_permissions: [
      'http://localhost/*',
      'http://127.0.0.1/*',
    ],
    commands: {
      'toggle-picker': {
        suggested_key: { default: 'Ctrl+Shift+F' },
        description: 'Toggle the FREX element picker',
      },
    },
  },
});
