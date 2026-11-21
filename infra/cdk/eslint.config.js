import { createConfig } from '../../eslint.config.base.js';

// lambda/ は実行環境（Node.js）で動く .mjs（TypeScript の対象外。単体試験は test/ から行う）。
export default [
  { ignores: ['cdk.out/**', 'lambda/**'] },
  ...createConfig(import.meta.dirname),
  {
    // CloudFormation テンプレート（JSON）を、形を決めずに any で受けて検査する試験（apps/api の *.db.test.ts と同じ扱い）
    files: ['test/**'],
    rules: {
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
];
