import { defineConfig } from 'vitest/config';

// DB を使う結合試験（スキーマの手書き部分・権限の存在確認。DES-048 のドリフト検査）。
// 試験用 DB（koutei_test）にマイグレーションを適用した状態で実行する：pnpm test:db
export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    environment: 'node',
    // ファイルは直列に実行する（並列にしない）。理由（RV2-006）：
    //  - 同じ試験用 DB を共有し、settings・settings-bulk・notices・permissions の試験は共有の行（状態・区分の名前と順序、
    //    お知らせ、有効な状態を使うタスク）を初期状態へ戻す・消すため、並列だと他のファイルの試験を壊す。
    //  - #8 GET /notices/active は全件を返すので、他のファイルのお知らせが混ざると件数の検査が崩れる。
    //  - 試験は後始末にロールバックを使わない。作った行は自分の分だけ消し、利用者・プロジェクトは残す
    //    （監査ログは追記専用で消せないため）。
    // 速度のために並列を有効にするなら、先にこれらの試験を行ごとに独立させること。
    fileParallelism: false,
    testTimeout: 30_000,
    // カバレッジ（7a 工程B・C。pnpm test:db:coverage。単体の coverage/ とは別の coverage-db/。どちらも git 管理外）
    coverage: {
      provider: 'v8',
      reportOnFailure: true,
      reportsDirectory: './coverage-db',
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
