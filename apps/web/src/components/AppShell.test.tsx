import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import { makeSession, renderApp, setPhone, stubApi } from '../test/helpers';

const f = messages.footer;

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

function setup() {
  stubApi({
    'GET /auth/session': () => makeSession('member'),
    'GET /notices/active': () => ({ items: [] }),
  });
  renderApp('/projects');
}

describe('第三者ライセンス表記のリンク（実装メモ 5.12）', () => {
  it('ログイン後の画面の最下部に、ビルドで生成した一覧へのリンクがある（新しいタブ・rel つき）', async () => {
    setup();
    const footer = await screen.findByRole('contentinfo', { name: f.label });
    const link = await screen.findByRole('link', { name: new RegExp(f.licenses) });
    expect(footer).toContainElement(link);
    expect(link).toHaveAttribute('href', '/third-party-notices.txt');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // 新しいタブで開くことを、読み上げにも伝える
    expect(link).toHaveAccessibleName(`${f.licenses}${f.licensesNote}`);
  });

  it('スマートフォンでも出る（下部タブと並ぶ）', async () => {
    setPhone(true);
    setup();
    expect(await screen.findByRole('link', { name: new RegExp(f.licenses) })).toHaveAttribute(
      'href',
      '/third-party-notices.txt',
    );
  });
});
