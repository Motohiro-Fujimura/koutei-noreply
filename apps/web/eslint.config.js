// ルートの共通設定（eslint.config.base.js）に、画面用（ブラウザ・React・アクセシビリティ・CSP）の規則を足す。
import globals from 'globals';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import { createConfig } from '../../eslint.config.base.js';

export default [
  // 計測用の Node のスクリプト（scripts/）は型検査の対象外（tsconfig に含めない）
  { ignores: ['scripts/**', '.perf-dist/**'] },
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
        {
          // SEC-092：SVAR の外枠は、既定だと外部 CDN から字体を読む（設計 16章-7）。fonts={false} を必須にする
          selector:
            "JSXOpeningElement[name.name=/^(Willow|WillowDark|Material)$/]:not(:has(JSXAttribute[name.name='fonts'][value.expression.value=false]))",
          message:
            'Willow・WillowDark・Material は fonts={false} を付ける（外部の字体を読まない。設計 16章-7）。',
        },
      ],
      // SEC-092：HTML を直接差し込む部品（Comments・Filter）と、それを含む Editor は使わない（SEC-018）
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@svar-ui/react-gantt',
              importNames: ['Editor', 'Comments'],
              message:
                'SVAR の Editor・Comments は使わない（HTML を差し込む部品を含む。SEC-018・SEC-092）。',
            },
          ],
          patterns: [
            {
              group: ['@svar-ui/react-editor', '@svar-ui/react-comments', '@svar-ui/react-filter'],
              message:
                'SVAR の Editor・Comments・Filter は使わない（HTML を差し込む部品。SEC-018・SEC-092）。',
            },
          ],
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
