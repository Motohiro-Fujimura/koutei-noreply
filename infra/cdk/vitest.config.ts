import { defineConfig } from 'vitest/config';

// CDK の単体試験（assertions）。AWS には接続しない。テンプレートの合成は重いので時間切れを長めにする。
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 180_000,
    hookTimeout: 180_000,
    // カバレッジ（7a 工程B。pnpm test:coverage。出力は coverage/ で git 管理外）
    coverage: {
      provider: 'v8',
      reportOnFailure: true,
      reportsDirectory: './coverage',
      reporter: ['text-summary', 'json-summary', 'json'],
      include: ['lib/**/*.ts', 'bin/**/*.ts', 'lambda/**/*.mjs'],
      // 起動の入口は単体の対象外（E2E・運用の確認で確かめる。PMO 決定 2026-11-24）
      exclude: ['**/*.d.mts', '**/*.d.ts', '**/*.test.ts', 'bin/app.ts'],
    },
  },
});
