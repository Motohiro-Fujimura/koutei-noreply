/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// API の開発用ポートは設計に明記がないため 3000 とする（実装メモ 5章に記録）。
const apiTarget = process.env['API_PROXY_TARGET'] ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
    },
  },
  build: {
    sourcemap: false,
    // CSP（script-src 'self'）のため、インラインのスクリプトを出さない。
    assetsInlineLimit: 0,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    css: false,
    // 一律に長くせず、既定に近い値にする。遅い試験だけ個別に長くする（RV1-010、実装メモ W1-18）
    testTimeout: 15_000,
    // 同じ機械で試験を並列に走らせすぎると jsdom + Mantine が遅くなるため、並列の数を制限する
    maxWorkers: 2,
  },
});
