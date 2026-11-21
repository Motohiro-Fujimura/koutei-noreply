import { defineConfig } from 'vitest/config';

// CDK の単体試験（assertions）。AWS には接続しない。テンプレートの合成は重いので時間切れを長めにする。
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
