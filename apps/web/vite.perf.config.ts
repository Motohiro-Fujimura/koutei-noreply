import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * SCR-08 のガント部品の性能の計測用（`pnpm --filter @app/web perf:gantt`）。製品のビルド（vite.config.ts）とは別。
 * 本番ビルド（minify あり・開発用の警告なし）で、計測用の入口（perf/gantt.html）だけを出す。
 */
export default defineConfig({
  root: 'perf',
  base: './',
  plugins: [react()],
  build: {
    // 製品の配信物（dist）に混ざらないよう、dist の外に出す（SEC-091。.gitignore 済み）
    outDir: '../.perf-dist/gantt',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: { input: 'perf/gantt.html' },
  },
  preview: { port: 5198, strictPort: true },
});
