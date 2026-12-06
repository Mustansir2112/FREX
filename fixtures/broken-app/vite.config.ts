import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { frex } from 'frex-plugin';

export default defineConfig({
  // frex() declares enforce:'pre', so ordering here is cosmetic — but listing
  // it first makes the intent obvious to anyone reading the config.
  plugins: [frex({ debug: false }), react(), tailwindcss()],
  server: { port: 5173 },
});
