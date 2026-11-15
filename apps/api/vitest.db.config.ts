import { defineConfig } from 'vitest/config';

// DB を使う結合試験（スキーマの手書き部分・権限の存在確認。DES-048 のドリフト検査）。
// 試験用 DB（koutei_test）にマイグレーションを適用した状態で実行する：pnpm test:db
export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
