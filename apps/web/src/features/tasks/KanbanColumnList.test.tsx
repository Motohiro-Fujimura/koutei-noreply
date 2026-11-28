import { DndContext } from '@dnd-kit/core';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KANBAN_RENDER_ALL_MAX } from './KanbanColumnList';
import { VirtualCards, type RecentCard } from './KanbanColumnList';
import type { KanbanCard } from './types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const cards = (n: number): KanbanCard[] =>
  Array.from(
    { length: n },
    (_, i) => ({ id: `c${i}`, name: `カード${i}` }) as unknown as KanbanCard,
  );

interface Props {
  n: number;
  activeId?: string | null;
  recent?: RecentCard | null;
  dragging?: boolean;
  confirmedCount?: number;
  list?: KanbanCard[];
}

function Board({
  n,
  activeId = null,
  recent = null,
  dragging = false,
  confirmedCount,
  list,
}: Props) {
  const data = list ?? cards(n);
  return (
    <DndContext>
      <VirtualCards
        cards={data}
        confirmedCount={confirmedCount ?? data.length}
        dragging={dragging}
        activeId={activeId}
        followActive={false}
        recent={recent}
        onFocusCard={() => undefined}
        renderCard={(card, i, slot) => (
          <li
            key={card.id}
            ref={slot.measure}
            data-index={i}
            data-card-id={card.id}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            aria-label={card.name}
            style={{ top: slot.top }}
          >
            {card.name}
            <button type="button" onClick={() => slot.onMenuOpenChange(true)}>
              開く{card.name}
            </button>
            <button type="button" onClick={() => slot.onMenuOpenChange(false)}>
              閉じる{card.name}
            </button>
          </li>
        )}
      />
    </DndContext>
  );
}

const drawn = () => screen.getAllByRole('listitem').map((e) => e.getAttribute('data-card-id'));

describe('VirtualCards（K1。7.7.5 列の仮想化との両立）', () => {
  it('30 枚以下は全部、31 枚以上は一部だけ描く', () => {
    const { unmount } = render(<Board n={30} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(30);
    unmount();
    render(<Board n={120} />);
    const n = screen.getAllByRole('listitem').length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(20);
  });

  it('つかんでいるカードは、見える範囲の外でも描き続ける（親が描き直しても）', () => {
    const { rerender } = render(<Board n={120} />);
    expect(drawn()).not.toContain('c90');
    rerender(<Board n={120} dragging activeId="c90" />);
    expect(drawn()).toContain('c90');
    rerender(<Board n={120} dragging activeId="c90" recent={null} />);
    expect(drawn()).toContain('c90');
  });

  it('焦点のあるカードは、親が描き直しても同じ要素のまま焦点を保つ', () => {
    const { rerender } = render(<Board n={120} />);
    const target = screen.getByLabelText('カード2');
    target.focus();
    expect(target).toHaveFocus();
    rerender(<Board n={120} dragging activeId="c2" />);
    rerender(<Board n={120} dragging activeId="c2" list={cards(120)} />);
    expect(screen.getByLabelText('カード2')).toBe(target);
    expect(target).toHaveFocus();
  });

  it('直前に置いたカードは必ず描き、置いた後に焦点がカードの外なら戻す', async () => {
    const { rerender } = render(<Board n={120} />);
    expect(drawn()).not.toContain('c100');
    rerender(<Board n={120} recent={{ id: 'c100', focus: true, seq: 1 }} />);
    expect(drawn()).toContain('c100');
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(screen.getByLabelText('カード100')).toHaveFocus();
  });

  it(`境：${KANBAN_RENDER_ALL_MAX} 枚は全部、${KANBAN_RENDER_ALL_MAX + 1} 枚から省く形に切り替わる`, () => {
    expect(KANBAN_RENDER_ALL_MAX).toBe(30);
    const { rerender } = render(<Board n={30} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(30);
    rerender(<Board n={31} />);
    expect(screen.getAllByRole('listitem').length).toBeLessThan(31);
    rerender(<Board n={30} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(30);
  });

  it('ドラッグの間は、確定の枚数が 31 枚以上から 30 枚以下になっても省く形のまま。置くと全部描く形に切り替わる（RVG-003 ③）', () => {
    const { rerender } = render(<Board n={40} />);
    expect(screen.getAllByRole('listitem').length).toBeLessThan(30);
    // ドラッグ中に確定の枚数（confirmedCount）が 20 になっても（途中の盤は 40 枚のまま）切り替えない
    rerender(<Board n={40} dragging activeId="c0" confirmedCount={20} />);
    expect(screen.getAllByRole('listitem').length).toBeLessThan(30);
    // 置いた後（確定が 20 枚。ドラッグ終了）は全部描く
    rerender(<Board n={20} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
  });

  it('ドラッグの間は、確定の枚数が 30 枚以下から 31 枚以上になっても全部描く形のまま（逆向き。RVG-003 ③）', () => {
    const { rerender } = render(<Board n={20} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    rerender(<Board n={120} dragging activeId="c0" confirmedCount={40} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(120);
    rerender(<Board n={120} />);
    expect(screen.getAllByRole('listitem').length).toBeLessThan(30);
  });

  it('ドラッグしていないときは、30 枚をまたいだら切り替わる（増える側も減る側も）', () => {
    const { rerender } = render(<Board n={30} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(30);
    rerender(<Board n={45} />);
    expect(screen.getAllByRole('listitem').length).toBeLessThan(30);
    rerender(<Board n={29} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(29);
  });

  it('⋮ のメニューを開いたカードは、見える範囲の外へスクロールしても描き続け、閉じると外れる', async () => {
    render(<Board n={120} />);
    expect(drawn()).toContain('c1');
    screen.getByRole('button', { name: '開くカード1' }).click();
    const box = document.querySelector<HTMLElement>('.kanban-scroll');
    if (!box) throw new Error('scroll box');
    await act(async () => {
      box.scrollTop = 20_000;
      box.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(drawn()).toContain('c1');
    expect(drawn()).not.toContain('c0');
    // 閉じると外れる
    await act(async () => {
      screen.getByRole('button', { name: '閉じるカード1' }).click();
    });
    expect(drawn()).not.toContain('c1');
  });

  it('前のカードの「閉じた」通知で、後から開いたカードの記録は消えない', async () => {
    render(<Board n={120} />);
    screen.getByRole('button', { name: '開くカード1' }).click();
    screen.getByRole('button', { name: '開くカード2' }).click();
    // 前のカード（1）の「閉じた」が後から来ても、2 は描き続ける
    screen.getByRole('button', { name: '閉じるカード1' }).click();
    const box = document.querySelector<HTMLElement>('.kanban-scroll');
    if (!box) throw new Error('scroll box');
    await act(async () => {
      box.scrollTop = 20_000;
      box.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(drawn()).toContain('c2');
    expect(drawn()).not.toContain('c1');
  });

  it('ドラッグの間は高さの記録を掃除しない：つかんだカードが途中の盤から消えて戻っても、測り直さない（RVG-016）', () => {
    // 測った高さを、カードごとに差し替えられるようにする
    const heights: Record<string, number> = { c0: 50, c1: 100, c2: 50 };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return { height: heights[this.dataset.cardId ?? ''] ?? 0 } as DOMRect;
    });
    const topOf = (id: string) =>
      Number.parseFloat(
        document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)?.style.top ?? 'NaN',
      );
    const three = cards(3);
    const { rerender } = render(<Board n={3} list={three} />);
    const c2Before = topOf('c2');
    // c1 をつかむ。別の列の上へ運ぶと、元の列の途中の盤から c1 が消える
    rerender(
      <Board n={2} list={[three[0]!, three[2]!]} dragging activeId="c1" confirmedCount={3} />,
    );
    // 元の列へ戻す。この間に実際の高さが変わっていても、つかんでいるカードは測り直さない
    heights.c1 = 200;
    rerender(<Board n={3} list={three} dragging activeId="c1" confirmedCount={3} />);
    expect(topOf('c2')).toBe(c2Before);
  });

  it('ドラッグが終わったら、列から消えたカードの高さの記録は捨てる（戻ってきたら測り直す。RVF-007）', () => {
    const heights: Record<string, number> = { c0: 50, c1: 100, c2: 50 };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return { height: heights[this.dataset.cardId ?? ''] ?? 0 } as DOMRect;
    });
    const topOf = (id: string) =>
      Number.parseFloat(
        document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)?.style.top ?? 'NaN',
      );
    const three = cards(3);
    const { rerender } = render(<Board n={3} list={three} />);
    const c2Before = topOf('c2');
    // c1 をつかんで別の列へ運ぶ（途中の盤から消える）→ ドラッグが終わる（確定の盤にも c1 はない）
    rerender(
      <Board n={2} list={[three[0]!, three[2]!]} dragging activeId="c1" confirmedCount={3} />,
    );
    rerender(<Board n={2} list={[three[0]!, three[2]!]} />);
    // 後から c1 が戻ってきて（実際の高さは 200）、つかまれたときは、記録がないので測り直す
    heights.c1 = 200;
    rerender(<Board n={3} list={three} dragging activeId="c1" confirmedCount={3} />);
    expect(topOf('c2')).toBe(c2Before + 100);
  });
});
