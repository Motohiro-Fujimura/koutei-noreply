import { MantineProvider } from '@mantine/core';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { theme } from './theme';

/**
 * CSP（style-src 'self'）のため、Mantine が実行時に差し込む <style>（テーマの CSS 変数・
 * 画面幅ごとの表示クラス）をやめ、同じ内容をビルドされる CSS ファイルとして持つ（SEC-092 ②）。
 * テーマ（theme.ts）を変えたら、このファイルを作り直す：
 *   UPDATE_MANTINE_CSS=1 pnpm --filter @app/web test mantineStaticCss
 */
const FILE = resolve(process.cwd(), 'src/generated/mantine-theme.css'); // apps/web で実行する
const HEADER =
  '/* 自動生成：src/mantineStaticCss.test.tsx（UPDATE_MANTINE_CSS=1 で作り直す）。手で直さない。\n' +
  "   Mantine が実行時に <style> で差し込む内容を、CSP（style-src 'self'）のためファイルにしたもの。 */\n";

function generate(): string {
  const html = renderToStaticMarkup(
    <MantineProvider theme={theme} defaultColorScheme="light">
      <div />
    </MantineProvider>,
  );
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1] ?? '');
  return HEADER + styles.join('\n') + '\n';
}

describe('Mantine の静的な CSS（CSP のため）', () => {
  it('実行時に <style> を差し込まない設定でも、テーマの CSS 変数・表示クラスが生成物と一致する', () => {
    const css = generate();
    if (process.env['UPDATE_MANTINE_CSS']) writeFileSync(FILE, css);
    expect(readFileSync(FILE, 'utf8')).toBe(css);
    expect(css).toContain('--mantine-font-family');
    expect(css).toContain('mantine-hidden-from-sm');
  });
});
