import type { Plugin } from 'vite';

/** ビルド ID の使える文字（英数字・`.`・`_`・`-`。最大 64 文字）。HTML や JS に埋め込むので、これ以外は拒否する。 */
const BUILD_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** 環境変数 VITE_BUILD_ID の値。未設定・空は 'dev'。形式が不正ならビルドを止める。 */
export function resolveBuildId(raw: string | undefined): string {
  if (raw === undefined || raw === '') return 'dev';
  if (!BUILD_ID_PATTERN.test(raw)) {
    throw new Error('VITE_BUILD_ID は英数字・.・_・- の 1〜64 文字で指定してください。');
  }
  return raw;
}

/**
 * `index.html` に `<meta name="build-id" content="…">` を出す（smoke が読む。ADR-006）。
 * 属性だけの要素で、インラインのスクリプト・スタイルは使わない（CSP）。
 */
export function buildIdMetaPlugin(buildId: string): Plugin {
  return {
    name: 'build-id-meta',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: { name: 'build-id', content: buildId },
          injectTo: 'head',
        },
      ];
    },
  };
}
