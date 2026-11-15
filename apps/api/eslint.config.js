import { createConfig } from '../../eslint.config.base.js';

// scripts/*.mjs は Node の補助スクリプト（TypeScript の対象外）。
export default [
  { ignores: ['scripts/**'] },
  ...createConfig(import.meta.dirname),
  {
    // HTTP の応答本文（JSON）を読む結合試験は、形を決めずに any で受けて検査する（型は zod のスキーマと値の検査で確かめる）。
    files: ['src/**/*.db.test.ts', 'src/test-support/**'],
    rules: {
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
];
