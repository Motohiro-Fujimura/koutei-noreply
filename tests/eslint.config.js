// tests/e2e・tests/perf の lint（ルートの `pnpm lint` から呼ぶ。RVT7-014）。
// 試験コードは進捗・計測値を console に出すため no-console は外す。型情報を使う規則は製品と同じ。
import { createConfig } from '../eslint.config.base.js';

export default [
  ...createConfig(import.meta.dirname),
  {
    files: ['**/*.ts'],
    rules: {
      'no-console': 'off',
      // Playwright の test()/expect の入れ子や、画面側の evaluate の中身で非同期が混ざるため、緩める規則はなし。必要なら個別に理由つきで外す。
    },
  },
  {
    ignores: [
      'eslint.config.js',
      'e2e/.output/**',
      'e2e/.state/**',
      'perf/.output/**',
      'perf/.state/**',
    ],
  },
];
