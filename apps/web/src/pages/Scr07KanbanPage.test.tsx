import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { Role } from '../shared';
import { baseRoutes, conflictBody, kanbanBody, PID, S1, S2, task, U2 } from '../test/taskFixtures';
import { problemResponse, renderApp, setPhone, stubApi, type ApiHandler } from '../test/helpers';

const m = messages.tasks.kanban;

function setup(
  role: Role,
  routes: Record<string, ApiHandler> = {},
  path = '/kanban',
  archived = false,
) {
  const api = stubApi({
    ...baseRoutes(role),
    'GET /views/kanban': () => kanbanBody(archived),
    'GET /tasks': () => ({
      items: [],
      total: 4,
      limit: 1,
      offset: 0,
      cursor: 1,
      today: '2026-11-14',
      dueSoonDays: 3,
    }),
    ...routes,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}

const column = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name}（`) });
const cardOf = (title: string) =>
  screen.getByLabelText(new RegExp(`、${title}、`), { selector: 'li' });
const ready = () => screen.findByRole('heading', { level: 1, name: m.title });
const moved = (api: ReturnType<typeof setup>['api'], id: string) =>
  api.calls('POST', `/tasks/${id}/move`).map((r) => r.body);

/**
 * jsdom には画面の配置がないため、dnd-kit が測る位置を DOM の並びから作る
 * （列は横に 250px ずつ、カードは列の中で縦に 100px ずつ）。ポインターのドラッグはこれでも再現できない。
 */
function stubLayout() {
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function rect(this: Element) {
    const box = (left: number, top: number, width: number, height: number) => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    });
    const colEl = this.closest('[data-column]');
    const cols = Array.from(document.querySelectorAll('[data-column]'));
    if (this instanceof HTMLElement && this.dataset['column'] !== undefined) {
      return box(cols.indexOf(this) * 250, 0, 240, 800);
    }
    if (this instanceof HTMLElement && this.dataset['cardId'] !== undefined && colEl) {
      const cards = Array.from(colEl.querySelectorAll('[data-card-id]'));
      return box(cols.indexOf(colEl) * 250 + 8, 40 + cards.indexOf(this) * 100, 224, 90);
    }
    return box(0, 0, 0, 0);
  };
  return {
    restore: () => {
      Element.prototype.getBoundingClientRect = original;
    },
  };
}

beforeEach(() => setPhone(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-07 かんばん', () => {
  it('状態の設定順に全列（0件の列を含む）を出し、見出しに件数。期限切れのカードにバッジ', async () => {
    setup('member');
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    expect(column('対応中')).toBeInTheDocument();
    expect(within(column('対応済み')).getByText(m.columnEmpty)).toBeInTheDocument();
    expect(screen.getByText(m.counts(3, 3))).toBeInTheDocument();
    const overdue = cardOf('タスク3');
    expect(overdue).toHaveClass('card-overdue');
    expect(overdue).toHaveTextContent(messages.tasks.due.overdue(4));
    expect(cardOf('タスク1')).not.toHaveClass('card-overdue');
    // REQ-030 の項目
    expect(cardOf('タスク1')).toHaveTextContent('新規開発');
    expect(cardOf('タスク1')).toHaveTextContent('担当者A');
    expect(cardOf('タスク1')).toHaveTextContent('40%');
  });

  it('▶：隣の列の末尾へ。先に動かし、POST /move に版番号・状態・直前のカードを送る。先頭の列の◀と末尾の列の▶は無効', async () => {
    const { api, user: u } = setup('member', {
      'POST /tasks/t1/move': () => ({ ...task(), id: 't1', version: 4, progress: 40 }),
    });
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    expect(screen.getByRole('button', { name: m.back('タスク1', '') })).toBeDisabled();
    await u.click(screen.getByRole('button', { name: m.forward('タスク1', '対応中') }));
    // 楽観的な更新：すぐ移動先の列にある
    expect(within(column('対応中')).getByLabelText(/、タスク1、/)).toBeInTheDocument();
    await waitFor(() => expect(moved(api, 't1')).toHaveLength(1));
    expect(moved(api, 't1')[0]).toEqual({ version: 3, statusId: S2, afterTaskId: 't3' });
    expect(within(column('完了')).queryAllByRole('listitem')[0]).toHaveTextContent(m.columnEmpty);
    const lastForward = within(column('完了'));
    expect(lastForward.queryByRole('button', { name: /へ進める/ })).not.toBeInTheDocument();
  });

  it('完了扱いの列へ移すと進捗率が即時に100%になる', async () => {
    const { user: u } = setup('member', {
      'POST /tasks/t3/move': () => ({ ...task(), id: 't3', version: 4, progress: 100 }),
    });
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    await u.click(within(cardOf('タスク3')).getByRole('button', { name: m.more('タスク3') }));
    await u.click(await screen.findByRole('menuitem', { name: m.pickStatus }));
    const dialog = await screen.findByRole('dialog', { name: messages.tasks.menu.title });
    await u.click(within(dialog).getByRole('button', { name: /完了/ }));
    await waitFor(() => expect(cardOf('タスク3')).toHaveTextContent('100%'));
    expect(within(column('完了')).getByLabelText(/、タスク3、/)).toBeInTheDocument();
  });

  it('409（VERSION_CONFLICT）：カードを元の位置へ戻し、操作の内容つきのダイアログ。［最新を読み込む］で取り直す', async () => {
    const { api, user: u } = setup('member', {
      'POST /tasks/t1/move': () =>
        problemResponse(409, 'VERSION_CONFLICT', conflictBody(task({ version: 6 }))),
    });
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    await u.click(screen.getByRole('button', { name: m.forward('タスク1', '対応中') }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    expect(dialog).toHaveTextContent(m.moveOp('タスク1', '未対応', '対応中'));
    expect(within(column('未対応')).getByLabelText(/、タスク1、/)).toBeInTheDocument();
    expect(within(column('対応中')).queryByLabelText(/、タスク1、/)).not.toBeInTheDocument();
    const before = api.calls('GET', '/views/kanban').length;
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.reload }));
    await waitFor(() => expect(api.calls('GET', '/views/kanban').length).toBeGreaterThan(before));
  });

  it('409 POSITION_STALE：ダイアログは出さず、元の位置に戻して取り直し、通知を出す', async () => {
    const { api, user: u } = setup('member', {
      'POST /tasks/t1/move': () => problemResponse(409, 'POSITION_STALE'),
    });
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    await u.click(screen.getByRole('button', { name: m.forward('タスク1', '対応中') }));
    expect(await screen.findByText(m.stale)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/views/kanban').length).toBeGreaterThan(1));
  });

  it('⋮ メニュー：末尾へ（同じ列の並び順だけの変更）', async () => {
    const { api, user: u } = setup('member', {
      'POST /tasks/t1/move': () => ({ ...task(), id: 't1', version: 4, progress: 40 }),
    });
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    await u.click(within(cardOf('タスク1')).getByRole('button', { name: m.more('タスク1') }));
    await u.click(await screen.findByRole('menuitem', { name: m.toBottom }));
    await waitFor(() => expect(moved(api, 't1')).toHaveLength(1));
    expect(moved(api, 't1')[0]).toEqual({ version: 3, statusId: S1, afterTaskId: 't2' });
  });

  it('キーボード（dnd-kit）：Space でつかむ → → で列を移る → Space で置く。日本語の読み上げ。Esc で取り消せる', async () => {
    const layout = stubLayout();
    try {
      const { api, user: u } = setup('member', {
        'POST /tasks/t1/move': () => ({ ...task(), id: 't1', version: 4, progress: 40 }),
      });
      await ready();
      await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
      // つかむ前の操作の案内がカードに結ばれている
      const described = cardOf('タスク1').getAttribute('aria-describedby') ?? '';
      expect(document.getElementById(described)).toHaveTextContent(m.instructions);
      cardOf('タスク1').focus();
      await u.keyboard(' ');
      expect(await screen.findByText(m.announce.grab('タスク1', '未対応', 1))).toBeInTheDocument();
      await u.keyboard('{ArrowRight}');
      expect(await screen.findByText(m.announce.move('対応中', 1))).toBeInTheDocument();
      // Esc で取り消す（要求は送らない）
      await u.keyboard('{Escape}');
      expect(await screen.findByText(m.announce.cancel)).toBeInTheDocument();
      expect(moved(api, 't1')).toHaveLength(0);
      await waitFor(() =>
        expect(within(column('未対応')).getByLabelText(/、タスク1、/)).toBeInTheDocument(),
      );
      // もう一度つかんで置く
      cardOf('タスク1').focus();
      await u.keyboard(' ');
      await u.keyboard('{ArrowRight}');
      await u.keyboard(' ');
      await waitFor(() => expect(moved(api, 't1')).toHaveLength(1));
      expect(moved(api, 't1')[0]).toEqual({ version: 3, statusId: S2, beforeTaskId: 't3' });
      expect(await screen.findByText(m.announce.drop('対応中', 1))).toBeInTheDocument();
    } finally {
      layout.restore();
    }
  });

  it('キーボード ↑ ↓（RV3-011 ⑤）：同じ列の中で順番を変え、置くと前後のカードつきで POST する', async () => {
    const layout = stubLayout();
    try {
      const { api, user: u } = setup('member', {
        'POST /tasks/t1/move': () => ({ ...task(), id: 't1', version: 4, progress: 40 }),
      });
      await ready();
      await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
      cardOf('タスク1').focus();
      await u.keyboard(' ');
      await u.keyboard('{ArrowDown}');
      expect(await screen.findByText(m.announce.move('未対応', 2))).toBeInTheDocument();
      await u.keyboard(' ');
      await waitFor(() => expect(moved(api, 't1')).toHaveLength(1));
      expect(moved(api, 't1')[0]).toEqual({ version: 3, statusId: S1, afterTaskId: 't2' });
    } finally {
      layout.restore();
    }
  });

  it('移動が重なったとき（RV3-011 ⑧）：失敗した移動だけを戻し、成功した別の移動は残す', async () => {
    let fail: () => void = () => {};
    const gate = new Promise<void>((r) => {
      fail = r;
    });
    const { user: u } = setup('member', {
      'POST /tasks/t1/move': async () => {
        await gate;
        return problemResponse(500, 'INTERNAL_ERROR');
      },
      'POST /tasks/t3/move': () => ({ ...task(), id: 't3', version: 4, progress: 40 }),
    });
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    await u.click(screen.getByRole('button', { name: m.forward('タスク1', '対応中') }));
    await u.click(screen.getByRole('button', { name: m.forward('タスク3', '対応済み') }));
    await waitFor(() =>
      expect(within(column('対応済み')).getByLabelText(/、タスク3、/)).toBeInTheDocument(),
    );
    fail();
    // t1 は元の列へ戻り、t3 は移動したまま
    await waitFor(() =>
      expect(within(column('未対応')).getByLabelText(/、タスク1、/)).toBeInTheDocument(),
    );
    expect(within(column('対応済み')).getByLabelText(/、タスク3、/)).toBeInTheDocument();
    expect(within(column('対応中')).queryByLabelText(/、タスク1、/)).not.toBeInTheDocument();
  });

  it('URL に参照できないプロジェクト・UUID でない値があってもかんばんを出す（RV3-011 ⑦）', async () => {
    const hidden = '9c9c9c9c-0000-4000-8000-000000000009';
    const { api } = setup('member', {}, `/kanban?project=${PID},${hidden},x&plan=zzz&actual=${U2}`);
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    const q = api.calls('GET', '/views/kanban')[0]?.query;
    expect(q?.getAll('projectId')).toEqual([PID]);
    expect(q?.has('plannedAssigneeId')).toBe(false);
    expect(q?.getAll('actualAssigneeId')).toEqual([U2]);
  });

  it('プロジェクトの一覧が取れないとき：条件を外してかんばんを出し、知らせを出す（RV3-021）', async () => {
    const { api } = setup(
      'member',
      { 'GET /projects': () => problemResponse(500, 'INTERNAL_ERROR') },
      `/kanban?project=${PID}`,
    );
    await ready();
    expect(
      await screen.findByText(
        messages.tasks.filter.loadFailed(messages.tasks.filter.loadFailedProjects),
      ),
    ).toBeInTheDocument();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    expect(api.calls('GET', '/views/kanban')[0]?.query.has('projectId')).toBe(false);
  });

  it('期間の開始が終了より後：骨組みでなく案内を出す（RV3-014）', async () => {
    setup('member', {}, '/kanban?due=range:2026-12-31..2026-12-01');
    expect(await screen.findByText(messages.tasks.filter.rangeHint)).toBeInTheDocument();
  });

  it('閲覧者：◀▶・⋮・＋・ドラッグを出さず、「編集」は「詳細」', async () => {
    setup('viewer');
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    expect(screen.queryByRole('button', { name: /へ進める|へ戻す/ })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: new RegExp('のメニュー') }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: m.addTo('未対応') })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: messages.tasks.kanban.create }),
    ).not.toBeInTheDocument();
    expect(cardOf('タスク1')).not.toHaveAttribute('aria-roledescription');
    expect(cardOf('タスク1')).not.toHaveAttribute('tabindex');
    expect(
      within(cardOf('タスク1')).getByRole('button', { name: new RegExp(m.detail) }),
    ).toBeInTheDocument();
  });

  it('アーカイブ中のプロジェクトのカードは◀▶が無効（理由を名札に持つ）で、ドラッグできない', async () => {
    setup('admin', {}, '/kanban', true);
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: m.forward('タスク1', '対応中') })).toBeDisabled(),
    );
    expect(screen.getByRole('button', { name: m.forward('タスク1', '対応中') })).toHaveAttribute(
      'title',
      m.archivedReason,
    );
    expect(cardOf('タスク1')).not.toHaveAttribute('aria-roledescription');
  });

  it('アーカイブ中のカードだけ、◀▶の無効の理由を aria-describedby で結ぶ（UI-011）', async () => {
    setup('admin', {}, '/kanban', true);
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    const forward = await screen.findByRole('button', { name: m.forward('タスク1', '対応中') });
    // title でも説明は読めてしまうので、属性と参照先の要素の文字を直接確かめる
    const refOf = (el: HTMLElement) => {
      const id = el.getAttribute('aria-describedby');
      expect(id).toBeTruthy();
      return document.getElementById(id ?? '');
    };
    expect(refOf(forward)).toHaveTextContent(m.archivedReason);
    const back = screen.getByRole('button', { name: m.back('タスク1', '') });
    expect(refOf(back)).toHaveTextContent(m.archivedReason);
    // 2 つのボタンは、同じカードの 1 つの要素を指す
    expect(refOf(back)).toBe(refOf(forward));
  });

  it('アーカイブ中でない先頭の列の◀は無効だが、理由は結ばない（UI-011）', async () => {
    setup('member');
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    const back = await screen.findByRole('button', { name: m.back('タスク1', '') });
    expect(back).toBeDisabled();
    expect(back).not.toHaveAttribute('aria-describedby');
  });

  it('列見出しの「＋」：その状態を初期値にして登録の枠を開く', async () => {
    const { user: u } = setup('member');
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    await u.click(screen.getByRole('button', { name: m.addTo('対応中') }));
    const drawer = await screen.findByRole('dialog', { name: messages.tasks.detail.titleNew });
    const status = await within(drawer).findByLabelText(
      `${messages.tasks.detail.label.statusId}${messages.common.requiredMark}`,
    );
    await waitFor(() => expect(status).toHaveValue(S2));
  });

  it('スマートフォン：状態ジャンプを出し、ドラッグ・並び順の操作は出さない', async () => {
    setPhone(true);
    const { user: u } = setup('member');
    await ready();
    await screen.findByRole('region', { name: m.columnLabel('未対応', 2) });
    expect(screen.getByRole('navigation', { name: m.jump })).toBeInTheDocument();
    // スマートフォンはセンサーなし：つかめない
    expect(cardOf('タスク1')).not.toHaveAttribute('aria-roledescription');
    await u.click(within(cardOf('タスク1')).getByRole('button', { name: m.more('タスク1') }));
    expect(await screen.findByRole('menuitem', { name: m.pickStatus })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: m.toTop })).not.toBeInTheDocument();
  });

  it('空・絞り込みの結果が0件・取得の失敗', async () => {
    setup('member', {
      'GET /views/kanban': () => ({
        ...kanbanBody(),
        columns: kanbanBody().columns.map((c) => ({ ...c, cards: [], count: 0 })),
      }),
    });
    expect(await screen.findByText(m.empty)).toBeInTheDocument();
    cleanup();
    setup(
      'member',
      {
        'GET /views/kanban': () => ({
          ...kanbanBody(),
          columns: kanbanBody().columns.map((c) => ({ ...c, cards: [], count: 0 })),
        }),
      },
      '/kanban?due=overdue',
    );
    expect(await screen.findByText(m.emptyFiltered)).toBeInTheDocument();
    cleanup();
    setup('member', { 'GET /views/kanban': () => problemResponse(500, 'INTERNAL_ERROR') });
    expect(await screen.findByText(m.loadFailed)).toBeInTheDocument();
  });

  it('絞り込み（URL）を API のクエリにする。かんばんは状態・並べ替えを送らない', async () => {
    const { api } = setup(
      'member',
      {},
      `/kanban?me=1&due=soon&actual=${U2}&status=${S1}&sort=name:asc`,
    );
    await ready();
    await waitFor(() => expect(api.calls('GET', '/views/kanban')).toHaveLength(1));
    const q = api.calls('GET', '/views/kanban')[0]?.query;
    expect(q?.get('mine')).toBe('true');
    expect(q?.get('due')).toBe('soon');
    expect(q?.getAll('actualAssigneeId')).toEqual([U2]);
    expect(q?.has('statusId')).toBe(false);
    expect(q?.has('sort')).toBe(false);
  });
});
