import { defineConfig } from 'tsup';

export default defineConfig({
  // validate-worker は CSV の検査を動かす作業用スレッドの入口（SEC-097）。server.js と同じ場所に出し、実行時に読み込む。
  // jobs は定期処理（purge。DES-067）、ops は運用担当者の CLI（ADR-010）の入口。同じイメージに入れる。
  entry: {
    server: 'src/server.ts',
    'validate-worker': 'src/csv/validate-worker.ts',
    jobs: 'src/jobs/main.ts',
    ops: 'src/ops/main.ts',
  },
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // @app/shared は TypeScript のソースのまま公開されているため、バンドルに含める。
  noExternal: ['@app/shared'],
});
