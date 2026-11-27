import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardResponse, DashboardTask } from '../features/dashboard/types';
import { messages } from '../messages';
import { baseRoutes, PID, S2, U1 } from '../test/taskFixtures';
import { renderApp, setPhone, stubApi } from '../test/helpers';

// 期限一覧の仮想化（設計 7.5「期限一覧の描画の省略」・ADR-012。BUG-008 の D1）
const m = messages.dashboard;
const N = 2000;
const OVERDUE = 1500;

const task = (i: number): DashboardTask => ({
  id: `t${i}`,
  project: { id: PID, name: '基幹システム更新' },
  name: `作業${i}`,
  plannedEndDate: i < OVERDUE ? '2026-11-01' : '2026-11-16',
  status: { id: S2, name: '対応中', isDone: false },
  plannedAssignee: { id: U1, displayName: '担当者A' },
  actualAssignee: null,
});
const all = Array.from({ length: N }, (_, i) => task(i));

const DASHBOARD: DashboardResponse = {
  cursor: 20,
  today: '2026-11-14',
  dueSoonDays: 3,
  overdue: { count: OVERDUE, items: all.slice(0, OVERDUE) },
  dueSoon: { count: N - OVERDUE, items: all.slice(OVERDUE) },
  projects: [
    {
      id: PID,
      name: '基幹システム更新',
      category: { id: 'c1', name: '新規開発' },
      taskCount: N,
      progressPercent: 0,
      overdueCount: OVERDUE,
      statusCounts: [{ statusId: S2, statusName: '対応中', count: N }],
    },
  ],
};

async function setup() {
  stubApi({ ...baseRoutes('member'), 'GET /views/dashboard': () => DASHBOARD });
  const utils = renderApp('/');
  const table = await screen.findByRole('table');
  return { ...utils, table, user: userEvent.setup() };
}
const rendered = (table: HTMLElement) => table.querySelectorAll('tr[data-task-id]');
/** 空白の行の高さ＋描いた行の高さ（jsdom では測れず、見込みの 37px） */
const totalHeight = (table: HTMLElement) => {
  let h = 0;
  for (const tr of Array.from(table.querySelectorAll('tbody > tr'))) {
    h += tr.hasAttribute('data-task-id')
      ? 37
      : parseFloat((tr.querySelector('td') as HTMLElement).style.height);
  }
  return h;
};
const scroller = (table: HTMLElement) => table.closest('.dash-due-scroll') as HTMLElement;

beforeEach(() => setPhone(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-05 期限一覧の仮想化（BUG-008 D1）', () => {
  it('2,000 行あっても描く行は限られ、件数と aria-rowcount はデータの件数になる', async () => {
    const { table } = await setup();
    expect(screen.getByRole('heading', { name: m.dueList.title(N) })).toBeInTheDocument();
    expect(table).toHaveAttribute('aria-rowcount', String(N + 1));
    const n = rendered(table).length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(60);
    // 先頭の行は aria-rowindex=2（見出しが 1）。空白の行（aria-hidden）は行として数えない
    expect(rendered(table)[0]).toHaveAttribute('aria-rowindex', '2');
    expect(rendered(table)[0]).toHaveAttribute('data-task-id', 't0');
    expect(within(table).getAllByRole('row')).toHaveLength(1 + n);
    // 先頭では上の空白を出さない（高さ 0 の行を出さない）
    expect(table.querySelectorAll('tbody > tr[aria-hidden="true"]')).toHaveLength(1);
  });

  it('スクロールすると最後の行まで届く', async () => {
    const { table } = await setup();
    const wrap = scroller(table);
    act(() => {
      wrap.scrollTop = 1_000_000;
      fireEvent.scroll(wrap);
    });
    await waitFor(() => expect(table.querySelector(`tr[data-task-id="t${N - 1}"]`)).not.toBeNull());
    const last = table.querySelector(`tr[data-task-id="t${N - 1}"]`);
    expect(last).toHaveAttribute('aria-rowindex', String(N + 1));
    expect(rendered(table).length).toBeLessThan(60);
    expect(table.querySelector('tr[data-task-id="t0"]')).toBeNull();
    // 末尾では下の空白を出さない
    expect(table.querySelectorAll('tbody > tr[aria-hidden="true"]')).toHaveLength(1);
  });

  it('Tab で行の間を移れる（タスク名のリンク。名札は「…を開く」のまま）', async () => {
    const { table, user } = await setup();
    const first = within(table).getByRole('link', { name: m.dueList.open('作業0') });
    first.focus();
    await user.tab();
    expect(document.activeElement).toBe(
      within(table).getByRole('link', { name: m.dueList.open('作業1') }),
    );
  });

  it('焦点のある行は、スクロールで範囲の外へ出ても描き続ける', async () => {
    const { table } = await setup();
    within(table)
      .getByRole('link', { name: m.dueList.open('作業0') })
      .focus();
    const wrap = scroller(table);
    act(() => {
      wrap.scrollTop = 40_000;
      fireEvent.scroll(wrap);
    });
    await waitFor(() => expect(table.querySelector('tr[data-task-id="t1090"]')).not.toBeNull());
    expect(table.querySelector('tr[data-task-id="t0"]')).not.toBeNull();
  });

  it('焦点の行が範囲の上にあっても下にあっても、表の高さは全行の高さの合計と一致する（RVG-001）', async () => {
    const { table } = await setup();
    expect(totalHeight(table)).toBe(N * 37);
    // 焦点が範囲より上：先頭の行に焦点を置いたまま下へ
    within(table)
      .getByRole('link', { name: m.dueList.open('作業0') })
      .focus();
    const wrap = scroller(table);
    act(() => {
      wrap.scrollTop = 40_000;
      fireEvent.scroll(wrap);
    });
    await waitFor(() => expect(table.querySelector('tr[data-task-id="t1090"]')).not.toBeNull());
    expect(table.querySelector('tr[data-task-id="t0"]')).not.toBeNull();
    expect(totalHeight(table)).toBe(N * 37);
    // 焦点が範囲より下：末尾付近の行に焦点を置いたまま、先頭へ戻る
    act(() => {
      wrap.scrollTop = 1_000_000;
      fireEvent.scroll(wrap);
    });
    const last = await within(table).findByRole('link', { name: m.dueList.open(`作業${N - 1}`) });
    last.focus();
    act(() => {
      wrap.scrollTop = 0;
      fireEvent.scroll(wrap);
    });
    await waitFor(() => expect(table.querySelector('tr[data-task-id="t0"]')).not.toBeNull());
    expect(table.querySelector(`tr[data-task-id="t${N - 1}"]`)).not.toBeNull();
    expect(totalHeight(table)).toBe(N * 37);
  });

  it('列幅は colgroup で固定する（行の出入りで揺れない）', async () => {
    const { table } = await setup();
    expect(table).toHaveClass('dash-due-table');
    expect(table.querySelectorAll('colgroup > col')).toHaveLength(6);
  });
});
