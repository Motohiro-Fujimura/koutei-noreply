import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardResponse, DashboardTask } from '../features/dashboard/types';
import { baseRoutes, PID, S2, U1 } from '../test/taskFixtures';
import { renderApp, stubApi } from '../test/helpers';

const dialog = vi.hoisted(() => ({ open: false }));
vi.mock('../lib/dialogStack', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  topmostDialogId: () => (dialog.open ? 'x' : null),
  useTopmostDialogId: () => (dialog.open ? 'x' : null),
}));

vi.mock('../features/tasks/viewContext', async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    // 行き先へ移らず、名札の消え方だけを見る
    useOpenTask: () => ({ create: vi.fn(), open: vi.fn() }),
  };
});

// 期限一覧の名札（設計 7.5「仮想化した表の省略の補い」②。UI-004。RVF-105〜115）
const NAME = '長い名前のタスク（全文が名札で読めること）';
const PROJECT = '基幹システム更新';
const t: DashboardTask = {
  id: 't1',
  project: { id: PID, name: PROJECT },
  name: NAME,
  plannedEndDate: '2026-11-01',
  status: { id: S2, name: '対応中', isDone: false },
  plannedAssignee: { id: U1, displayName: '担当者A' },
  actualAssignee: null,
};
const DASHBOARD: DashboardResponse = {
  cursor: 20,
  today: '2026-11-14',
  dueSoonDays: 3,
  overdue: { count: 1, items: [t] },
  dueSoon: { count: 0, items: [] },
  projects: [
    {
      id: PID,
      name: PROJECT,
      category: { id: 'c1', name: '新規開発' },
      taskCount: 1,
      progressPercent: 0,
      overdueCount: 1,
      statusCounts: [{ statusId: S2, statusName: '対応中', count: 1 }],
    },
  ],
};

// jsdom は寸法を測れない。省略されているセル（scrollWidth > clientWidth）を作る
let truncated = true;
const tip = () => screen.queryByTestId('dash-cell-tip');

beforeEach(() => {
  truncated = true;
  dialog.open = false;
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() =>
    truncated ? 200 : 0,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 100);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function setup() {
  stubApi({ ...baseRoutes('member'), 'GET /views/dashboard': () => DASHBOARD });
  renderApp('/');
  const table = await screen.findByRole('table');
  const link = await screen.findByRole('link', { name: new RegExp(NAME) });
  const cell = (text: string) => table.querySelector(`td[data-tip="${text}"]`) as HTMLElement;
  return { table, link, cell, user: userEvent.setup() };
}

describe('SCR-05 期限一覧の名札（UI-004）', () => {
  it('焦点で全文が出て、外れると消える。読み上げには出さず title も role も付けない', async () => {
    const { table, link } = await setup();
    expect(tip()).toBeNull();
    act(() => link.focus());
    expect(tip()).toHaveTextContent(NAME);
    expect(tip()).toHaveAttribute('aria-hidden', 'true');
    expect(tip()).not.toHaveAttribute('role');
    expect(table.querySelector('[title]')).toBeNull();
    act(() => link.blur());
    expect(tip()).toBeNull();
  });

  it('省略されていないセルでは出ない（RVF-111）', async () => {
    truncated = false;
    const { link } = await setup();
    act(() => link.focus());
    expect(tip()).toBeNull();
  });

  it('マウスで出て、離れると消える。名札の上へ移しても消えず、名札から出ると消える（RVF-106）', async () => {
    const { cell } = await setup();
    const c = cell(PROJECT);
    fireEvent.mouseOver(c);
    expect(tip()).toHaveTextContent(PROJECT);
    expect(tip()).toHaveStyle({ pointerEvents: 'auto' });
    // 枠 → 名札
    fireEvent.mouseLeave(c.closest('.dash-due-scroll') as HTMLElement, { relatedTarget: tip() });
    expect(tip()).not.toBeNull();
    // 名札 → 枠の外
    fireEvent.mouseLeave(tip() as HTMLElement, { relatedTarget: document.body });
    expect(tip()).toBeNull();
  });

  it('名札から枠へ戻っても消えない', async () => {
    const { cell } = await setup();
    const c = cell(PROJECT);
    fireEvent.mouseOver(c);
    fireEvent.mouseLeave(tip() as HTMLElement, { relatedTarget: c });
    expect(tip()).not.toBeNull();
  });

  it('data-tip の無いセルでは出ない', async () => {
    const { table } = await setup();
    const end = table.querySelector('tbody td:not([data-tip])') as HTMLElement;
    fireEvent.mouseOver(end);
    expect(tip()).toBeNull();
  });

  it('Esc で閉じる。変換中の Esc では閉じない（RVF-115）', async () => {
    const { link, user } = await setup();
    act(() => link.focus());
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true });
    expect(tip()).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(tip()).toBeNull();
  });

  it('焦点の名札を優先する。焦点が外れるとマウスの下のセルの名札になる（RVF-109）', async () => {
    const { link, cell } = await setup();
    act(() => link.focus());
    fireEvent.mouseOver(cell(PROJECT));
    expect(tip()).toHaveTextContent(NAME);
    act(() => link.blur());
    expect(tip()).toHaveTextContent(PROJECT);
  });

  it('スクロールでは消えず、基準のセルが見える範囲から外れたときだけ消える（RVF-105）', async () => {
    const { link, cell } = await setup();
    act(() => link.focus());
    fireEvent.scroll(window);
    expect(tip()).not.toBeNull();
    const out = { top: -500, bottom: -460, left: 0, right: 100 } as DOMRect;
    vi.spyOn(cell(NAME), 'getBoundingClientRect').mockReturnValue(out);
    vi.spyOn(
      cell(NAME).closest('.dash-due-scroll') as HTMLElement,
      'getBoundingClientRect',
    ).mockReturnValue({ top: 0, bottom: 400, left: 0, right: 600, height: 400 } as DOMRect);
    fireEvent.scroll(window);
    expect(tip()).toBeNull();
  });

  it('出ている間だけ scroll・resize を受け、消えたら外す（RVF-107）', async () => {
    const { link } = await setup();
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    act(() => link.focus());
    expect(add.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['scroll', 'resize']));
    act(() => link.blur());
    expect(remove.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining(['scroll', 'resize']),
    );
  });

  it('下に入りきらないときはセルの上へ出す。隙間はない（RVF-108・106）', async () => {
    const { link, cell } = await setup();
    vi.spyOn(cell(NAME), 'getBoundingClientRect').mockReturnValue({
      top: 700,
      bottom: 740,
      left: 10,
      right: 100,
    } as DOMRect);
    vi.spyOn(
      cell(NAME).closest('.dash-due-scroll') as HTMLElement,
      'getBoundingClientRect',
    ).mockReturnValue({ top: 300, bottom: 760, left: 0, right: 600, height: 460 } as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(50);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(760);
    act(() => link.focus());
    expect(tip()?.style.top).toBe('650px');
  });

  it('ダイアログが開いている間は出さない（RVF-110）', async () => {
    const { link } = await setup();
    dialog.open = true;
    act(() => link.focus());
    expect(tip()).toBeNull();
  });

  it('リンクを押すと名札が消える（RVF-110）', async () => {
    const { link } = await setup();
    act(() => link.focus());
    expect(tip()).not.toBeNull();
    fireEvent.click(link);
    expect(tip()).toBeNull();
  });
});
