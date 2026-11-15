import { defineConfig } from 'vitest/config';

// 単体試験。DB を必要としない（DB を使う試験は vitest.db.config.ts・pnpm test:db）。
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.db.test.ts', 'src/generated/**'],
    environment: 'node',
    // 各パッケージの試験・lint が同時に動く環境（pnpm -r）でも、最初の要求の組み立てで時間切れにならないよう長めにする（RV0-029 と同じ種類の不安定さ）。
    testTimeout: 20_000,
  },
});
