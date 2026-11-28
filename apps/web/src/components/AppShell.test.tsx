import { cleanup, screen, within } from '@testing-library/react';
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

describe('共通のフッターのリンク（設計 5.1.1。実装メモ 5.12）', () => {
  it('ログイン後の画面の最下部に、利用目的と第三者のライセンス表記の 2 リンクがある（新しいタブ・rel つき）', async () => {
    setup();
    const footer = await screen.findByRole('contentinfo', { name: f.label });
    expect(screen.getAllByRole('contentinfo')).toHaveLength(1);
    const purpose = await screen.findByRole('link', { name: new RegExp(f.purpose) });
    const licenses = await screen.findByRole('link', { name: new RegExp(f.licenses) });
    expect(footer).toContainElement(purpose);
    expect(footer).toContainElement(licenses);
    expect(purpose).toHaveAttribute('href', '/purpose.txt');
    expect(licenses).toHaveAttribute('href', '/third-party-notices.txt');
    for (const link of [purpose, licenses]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    // 新しいタブで開くことを、読み上げにも伝える
    expect(purpose).toHaveAccessibleName(`${f.purpose}${f.newTabNote}`);
    expect(licenses).toHaveAccessibleName(`${f.licenses}${f.newTabNote}`);
  });

  it('PC では左寄せで、下部タブの下余白のクラスは付かない', async () => {
    setup();
    const footer = await screen.findByRole('contentinfo', { name: f.label });
    expect(footer).not.toHaveClass('app-footer-center');
    expect(footer).not.toHaveClass('app-footer-tabbar');
  });

  it('スマートフォンでも出る（下部タブと並ぶ。下部タブの下余白のクラスが付く）', async () => {
    setPhone(true);
    setup();
    expect(await screen.findByRole('link', { name: new RegExp(f.purpose) })).toHaveAttribute(
      'href',
      '/purpose.txt',
    );
    expect(screen.getByRole('link', { name: new RegExp(f.licenses) })).toHaveAttribute(
      'href',
      '/third-party-notices.txt',
    );
    expect(screen.getByRole('contentinfo')).toHaveClass('app-footer-tabbar');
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
      cleanup();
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
