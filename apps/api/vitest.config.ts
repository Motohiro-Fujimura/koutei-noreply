import { defineConfig } from 'vitest/config';

// 単体試験。DB を必要としない（DB を使う試験は vitest.db.config.ts・pnpm test:db）。
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.db.test.ts', 'src/generated/**'],
    environment: 'node',
    // 各パッケージの試験・lint が同時に動く環境（pnpm -r）でも、最初の要求の組み立てで時間切れにならないよう長めにする（RV0-029 と同じ種類の不安定さ）。
    testTimeout: 20_000,
    // カバレッジ（7a 工程B。pnpm test:coverage。出力は coverage/ で git 管理外）
    coverage: {
      provider: 'v8',
      reportOnFailure: true,
      reportsDirectory: './coverage',
      reporter: ['text-summary', 'json-summary', 'json'],
      include: ['src/**/*.ts'],
      // 起動の入口は単体の対象外（E2E・運用の確認で確かめる。PMO 決定 2026-11-24）
      exclude: [
        'src/**/*.test.ts',
        'src/generated/**',
        'src/test-support/**',
        'src/server.ts',
        'src/jobs/main.ts',
        'src/ops/main.ts',
        'src/csv/validate-worker.ts',
      ],
    },
  },
});
