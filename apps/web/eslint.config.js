// ルートの共通設定（eslint.config.base.js）に、画面用（ブラウザ・React・アクセシビリティ・CSP）の規則を足す。
import globals from 'globals';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import { createConfig } from '../../eslint.config.base.js';

/** SVAR の外枠（既定だと外部 CDN から字体を読む。設計 16章-7） */
const SVAR_THEMES = 'Willow|WillowDark|Material';

export default [
  // 計測用の Node のスクリプト（scripts/）と、試験用の仮のソース（test-fixtures/）は型検査の対象外（tsconfig に含めない）
  { ignores: ['scripts/**', '.perf-dist/**', 'test-fixtures/**'] },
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
        {
          // SEC-096 ①：別名の読み込み（import { Willow as Theme }）は、上の JSX の名前の検査をすり抜ける。
          // 外枠の名前のまま（Willow など）読み込んだものだけを使えるようにする
          selector: `ImportSpecifier[imported.name=/^(${SVAR_THEMES})$/]:not([local.name=/^(${SVAR_THEMES})$/])`,
          message:
            'Willow・WillowDark・Material は別名で読み込まない（fonts={false} の検査をすり抜けるため。SEC-096）。',
        },
        {
          // SEC-096 ①：createElement(Willow, …) などの JSX を使わない呼び出し
          selector: `CallExpression[callee.name=/^(createElement|cloneElement|jsx|jsxs|jsxDEV)$/][arguments.0.name=/^(${SVAR_THEMES})$/], CallExpression[callee.property.name=/^(createElement|cloneElement)$/][arguments.0.name=/^(${SVAR_THEMES})$/]`,
          message:
            'Willow・WillowDark・Material は JSX（fonts={false} 付き）で使う。createElement 等では使わない（SEC-096）。',
        },
        {
          // SEC-096 ①：動的な import・require は、import の規則（no-restricted-imports）の対象外
          selector:
            "ImportExpression[source.value=/^@svar-ui\\/react-(core|gantt)$/], CallExpression[callee.name='require'][arguments.0.value=/^@svar-ui\\/react-(core|gantt)$/]",
          message:
            '@svar-ui/react-core・react-gantt は静的な import で読み込む（読み込める名前を規則で絞っているため。SEC-096）。',
        },
      ],
      // SEC-092：HTML を直接差し込む部品（Comments・Filter）と、それを含む Editor は使わない（SEC-018）
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              // RVF-027：Esc を最前面の 1 つだけが受ける仕組み（設計 5.12.2）に入るため、直接使わない
              name: '@mantine/core',
              importNames: [
                'Modal',
                'Drawer',
                'ModalRoot',
                'DrawerRoot',
                'ModalBase',
                'ModalStack',
                'DrawerStack',
                'useModalsStack',
                'useDrawersStack',
              ],
              message: 'AppModal・AppDrawer を使う（設計 5.12.2。RVF-032）。',
            },
            {
              name: '@svar-ui/react-gantt',
              importNames: ['Editor', 'Comments'],
              message:
                'SVAR の Editor・Comments は使わない（HTML を差し込む部品を含む。SEC-018・SEC-092）。',
            },
            {
              // SEC-096 ①：react-core は月曜始まりの Locale のためだけに使う。外枠（Willow など）はここから読まない。
              // 名前空間の import（import * as core）・既定の import も、この指定で禁止される
              name: '@svar-ui/react-core',
              allowImportNames: ['Locale'],
              message:
                '@svar-ui/react-core から読めるのは Locale だけ（Willow・WillowDark・Material は fonts={false} の検査のため react-gantt から読む。SEC-096）。',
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
    // RVF-027・033：AppModal・AppDrawer の中だけは Mantine の Modal・Drawer を直接使える。
    // 禁止を丸ごと外さず、同じ規則から @mantine/core の指定だけを除く（SVAR の禁止は効いたまま）
    files: ['src/components/AppModal.tsx', 'src/components/AppDrawer.tsx'],
    rules: {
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
            {
              name: '@svar-ui/react-core',
              allowImportNames: ['Locale'],
              message: '@svar-ui/react-core から読めるのは Locale だけ（SEC-096）。',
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
    },
  },
  {
    files: ['*.config.{ts,js}', 'vitest.setup.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
];
