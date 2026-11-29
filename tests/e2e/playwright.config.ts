/**
 * E2E の設定（テスト計画書 4.2・4.3・5章、工程D）。
 *  - 実ブラウザ：Chrome（既定）と Edge（project だけ用意。TC-225 で使う）。PC にインストール済みのものを使う
 *    （`channel`）。Playwright 同梱のブラウザの取得は不要。
 *  - サーバー：E2E 用の API（3100）と画面（5273）を webServer で起動する。API は koutei_e2e だけを向く。
 *    開発用のサーバー（3000・5173）や koutei_dev には触れない。
 *  - 実行前に `pnpm e2e:setup`（DB の作り直し・初期データ）が必要。
 */
import { defineConfig, devices } from '@playwright/test';
import { API_DIR, API_ORIGIN, WEB_DIR, WEB_ORIGIN, WEB_PORT, apiServerEnv } from './support/env.js';

export default defineConfig({
  testDir: './specs',
  // ST-04・ST-07 は専用の設定（playwright.st04.config.ts・playwright.st07.config.ts）でだけ動かす。通常の通しには入れない（RVF-066）
  testIgnore: ['**/st04-*.spec.ts', '**/st07-*.spec.ts'],
  outputDir: './.output/test-results',
  // DB を1つ共有し、同じ利用者の TOTP は同じ区間を再利用できないため、直列で動かす
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env['CI'],
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { outputFolder: './.output/report', open: 'never' }]],
  use: {
    baseURL: WEB_ORIGIN,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome' } },
    { name: 'edge', use: { ...devices['Desktop Edge'], channel: 'msedge' } },
  ],
  webServer: [
    {
      // tsx で TypeScript のまま起動（開発用の起動と同じ。製品のビルドは不要）
      command: 'node --import tsx src/server.ts',
      cwd: API_DIR,
      env: apiServerEnv(),
      url: `${API_ORIGIN}/healthz`,
      // 開発用のサーバーを誤って使い回さないよう、既存のサーバーは使わない
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `node ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      cwd: WEB_DIR,
      env: { API_PROXY_TARGET: API_ORIGIN },
      url: WEB_ORIGIN,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
