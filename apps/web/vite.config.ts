import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig } from 'vite'

/** Relay API (apps/api, PORT=3100). Same-origin through this proxy, so the session cookie is first-party. */
const API_TARGET = process.env.VITE_API_TARGET ?? 'http://localhost:3100'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    // Must come before the React plugin so generated routes are code-split.
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
    // `@smm/shared` resolves to its TypeScript source (no build step in dev).
    conditions: ['@smm/source', ...defaultClientConditions],
  },
  server: {
    // WEB_PORT lets parallel checkouts run their own dev server (the API port comes from VITE_API_TARGET).
    port: process.env.WEB_PORT ? Number(process.env.WEB_PORT) : 5173,
    proxy: { '/api': { target: API_TARGET, changeOrigin: false, xfwd: true } },
  },
  preview: {
    proxy: { '/api': { target: API_TARGET, changeOrigin: false, xfwd: true } },
  },
})
