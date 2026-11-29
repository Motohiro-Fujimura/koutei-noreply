// tests/e2e・tests/perf の lint（ルートの `pnpm lint` から呼ぶ。RVT7-014）。
// 試験コードは進捗・計測値を console に出すため no-console は外す。型情報を使う規則は製品と同じ。
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { createConfig } from '../eslint.config.base.js';

export default [
  ...createConfig(import.meta.dirname),
  {
    files: ['**/*.ts', '**/*.mjs'],
    rules: {
      'no-console': 'off',
      // Playwright の test()/expect の入れ子や、画面側の evaluate の中身で非同期が混ざるため、緩める規則はなし。必要なら個別に理由つきで外す。
    },
  },
  {
    // 負荷の道具は、素の fetch を使わない（3xx を追わない perfFetch を使う。SEC-198・RVF-071）。support.ts は perfFetch の実体
    files: ['**/perf/**/*.ts'],
    ignores: ['**/perf/support.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message: '素の fetch は使わず、support.ts の perfFetch を使う（3xx を追わない）',
        },
      ],
    },
  },
  {
    // *.mjs は tsconfig に含めない単体の Node スクリプト（例：e2e/st04-scan.mjs）。型情報を使わない設定で lint する（RVF-073）
    files: ['**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ...tseslint.configs.disableTypeChecked.languageOptions,
      globals: { ...globals.node },
    },
  },
  {
    ignores: ['eslint.config.js', '**/.output/**', '**/.state/**'],
  },
];
