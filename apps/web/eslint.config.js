// ルートの共通設定（eslint.config.base.js）に、画面用（ブラウザ・React・アクセシビリティ・CSP）の規則を足す。
import globals from 'globals';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import { createConfig } from '../../eslint.config.base.js';

export default [
  ...createConfig(import.meta.dirname),
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks, 'jsx-a11y': jsxA11y },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.flatConfigs.recommended.rules,
      // 設計 16章-7：HTML の直接差し込み・eval 系を使わない（CSP）。
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'dangerouslySetInnerHTML は使わない（基本設計 11章・CSP）。',
        },
      ],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      // JSX の onClick などで Promise を返す関数を渡す場合を許す
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  {
    // 試験コード：模擬の fetch は async でも await しない・URL を文字列化するなど、型付き規則が合わない
    files: ['**/*.test.{ts,tsx}', 'src/test/**', 'vitest.setup.ts'],
    rules: {
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-base-to-string': 'off',
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  {
    files: ['*.config.{ts,js}', 'vitest.setup.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
];
