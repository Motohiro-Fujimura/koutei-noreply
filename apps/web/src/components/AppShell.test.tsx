import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

describe('プロジェクトの選択の件数が多いとき（BUG-006）', () => {
  const PICKER = messages.tasks.context;
  async function open(count: number) {
    stubApi({
      'GET /auth/session': () => makeSession('member'),
      'GET /notices/active': () => ({ items: [] }),
      'GET /projects': () => ({
        items: Array.from({ length: count }, (_, i) => ({
          id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          name: `プロジェクト${i}`,
          isArchived: false,
        })),
      }),
    });
    renderApp('/tasks');
    await userEvent.click(
      await screen.findByRole('button', { name: new RegExp(`^${PICKER.project}：`) }),
    );
    return screen.findByLabelText(PICKER.popupLabel);
  }

  it('一覧には高さの上限があり、中でスクロールする（50件・200件）', async () => {
    for (const n of [50, 200]) {
      const dialog = await open(n);
      const first = within(dialog).getAllByRole('checkbox')[0] as HTMLElement;
      const list = first.closest('.project-picker-list') as HTMLElement;
      expect(list).not.toBeNull();
      expect(list.style.maxHeight).toBe('min(50vh, 360px)');
      expect(list.style.overflowY).toBe('auto');
      expect(within(list).getAllByRole('checkbox')).toHaveLength(n);
      document.body.innerHTML = '';
      vi.unstubAllGlobals();
    }
  });

  it('［アーカイブを含む］と［選択を解除］は、スクロールする一覧の外に出ている', async () => {
    const dialog = await open(50);
    const list = dialog.querySelector('.project-picker-list') as HTMLElement;
    expect(list).not.toContainElement(within(dialog).getByLabelText(PICKER.includeArchived));
    expect(list).not.toContainElement(within(dialog).getByRole('button', { name: PICKER.clear }));
  });
});
