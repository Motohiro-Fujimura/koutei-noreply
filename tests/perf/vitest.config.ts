import { defineConfig } from 'vitest/config';

// 負荷の道具の単体試験（DB・ネットワーク外部接続なし。pnpm test:perf）。
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['*.test.ts'],
    environment: 'node',
  },
});
