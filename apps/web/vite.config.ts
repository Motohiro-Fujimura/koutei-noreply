/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { buildIdMetaPlugin, resolveBuildId } from './build-id.js';
import { purposeTxtPlugin } from './purpose-txt.js';
import { thirdPartyNoticesPlugin } from './third-party-notices.js';

// API の開発用ポートは設計に明記がないため 3000 とする（実装メモ 5章に記録）。
const apiTarget = process.env['API_PROXY_TARGET'] ?? 'http://127.0.0.1:3000';

// 画面のビルド ID（RV7-010）。CI が環境変数 VITE_BUILD_ID（API の BUILD_ID と同じ値）で渡す。未設定は 'dev'。
const buildId = resolveBuildId(process.env['VITE_BUILD_ID']);

export default defineConfig({
  plugins: [
    react(),
    buildIdMetaPlugin(buildId),
    // 「このシステムの利用目的」を dist/purpose.txt に出す（文面は src/messages/purpose.ts の 1 か所。RV7-025）
    purposeTxtPlugin(),
    // 第三者ライセンスの一覧を dist/third-party-notices.txt に出し、許可リスト外のライセンスがあればビルドを止める（実装メモ 5.12）
    thirdPartyNoticesPlugin({
      headerFile: fileURLToPath(new URL('./THIRD_PARTY_NOTICES.md', import.meta.url)),
    }),
  ],
  define: { __BUILD_ID__: JSON.stringify(buildId) },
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
    // カバレッジ（7a 工程B。pnpm test:coverage。出力は coverage/ で git 管理外）
    coverage: {
      provider: 'v8',
      reportOnFailure: true,
      reportsDirectory: './coverage',
      reporter: ['text-summary', 'json-summary', 'json'],
      include: ['src/**/*.{ts,tsx}'],
      // 起動の入口は単体の対象外（E2E・運用の確認で確かめる。PMO 決定 2026-11-24）
      exclude: ['src/**/*.test.{ts,tsx}', 'src/**/*.d.ts', 'src/main.tsx', 'src/test/**'],
    },
  },
});
