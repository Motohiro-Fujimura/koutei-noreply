import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { Role } from '../shared';
import {
  baseRoutes,
  projectsBody,
  conflictBody,
  listBody,
  listItem,
  PID,
  S1,
  S2,
  S3,
  S4,
  task,
  TID,
  U1,
} from '../test/taskFixtures';
import { problemResponse, renderApp, setPhone, stubApi, type ApiHandler } from '../test/helpers';

const m = messages.tasks.list;

const ROWS = () => [
  listItem({
    id: TID,
    no: 1,
    name: '設計レビューの実施',
    plannedEndDate: '2026-11-09',
    status: { id: S2, name: '対応中', isDone: false },
    hoursVariance: '-4.50',
  }),
  listItem({
    id: 'b2c3d4e5-0000-4000-8000-000000000002',
    no: 2,
    name: '完了済みの作業',
    plannedEndDate: '2026-11-01',
    status: { id: S4, name: '完了', isDone: true },
    hoursVariance: '1.50',
  }),
];

function setup(role: Role, routes: Record<string, ApiHandler> = {}, path = '/tasks') {
  const api = stubApi({
    ...baseRoutes(role),
    'GET /tasks': () => listBody(ROWS()),
    [`GET /tasks/${TID}`]: () => task(),
    ...routes,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}

const baseProjects = () => projectsBody();
const ready = () => screen.findByRole('table', { name: m.tableLabel });

beforeEach(() => setPhone(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-06 タスク一覧', () => {
  it('Excel の列順で表を出し、期限切れの行にバッジ、完了扱いの行には出さない。件数・続きの表示。［CSV 出力］と注記を出す', async () => {
    const { api } = setup('member');
    const table = await ready();
    const heads = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent ?? '');
    expect(heads.slice(0, 6).join('|')).toContain('No.');
    expect(heads[1]).toContain(m.cols.name);
    expect(heads[2]).toContain(m.cols.category);
    expect(heads[3]).toContain(m.cols.project);
    expect(heads[4]).toContain(m.cols.status);
    expect(heads[5]).toContain(m.cols.plannedEnd);
    expect(heads).toHaveLength(17);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent(messages.tasks.due.overdue(5));
    expect(rows[0]).toHaveClass('row-overdue');
    expect(rows[1]).not.toHaveTextContent('期限切れ');
    expect(screen.getByText(m.counts(2, 2, false))).toBeInTheDocument();
    expect(screen.getByText(m.footer(2, 2))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^CSV 出力（2 件）/ })).toBeEnabled();
    expect(screen.getByText(messages.csvImport.export.note)).toBeInTheDocument();
    const req = api.calls('GET', '/tasks')[0];
    expect(req?.query.get('limit')).toBe('1000');
    expect(req?.query.get('offset')).toBe('0');
  });

  it('URL の絞り込み・並べ替えを API のクエリにする（project・状態は繰り返し）', async () => {
    const { api } = setup(
      'member',
      {},
      `/tasks?project=${PID}&me=1&status=${S1},${S2}&due=soon&plan=${U1},none&sort=plannedEndDate:desc`,
    );
    await ready();
    const q = api.calls('GET', '/tasks')[0]?.query;
    expect(q?.getAll('projectId')).toEqual([PID]);
    expect(q?.getAll('statusId')).toEqual([S1, S2]);
    expect(q?.get('mine')).toBe('true');
    expect(q?.get('due')).toBe('soon');
    expect(q?.getAll('plannedAssigneeId')).toEqual([U1, 'none']);
    expect(q?.get('sort')).toBe('plannedEndDate:desc');
    // 絞り込み中は「全 N 件のうち M 件」
    expect(await screen.findByText(/絞り込み中：全/)).toBeInTheDocument();
  });

  it('見出しを押すと 昇順 → 降順 → 既定 の順に並べ替える（aria-sort）', async () => {
    const { api, user: u } = setup('member');
    const table = await ready();
    const header = () => within(table).getByRole('columnheader', { name: new RegExp(m.cols.name) });
    expect(header()).toHaveAttribute('aria-sort', 'none');
    await u.click(within(header()).getByRole('button'));
    await waitFor(() => expect(header()).toHaveAttribute('aria-sort', 'ascending'));
    await waitFor(() =>
      expect(api.calls('GET', '/tasks').some((r) => r.query.get('sort') === 'name:asc')).toBe(true),
    );
    await u.click(within(header()).getByRole('button'));
    await waitFor(() => expect(header()).toHaveAttribute('aria-sort', 'descending'));
    await u.click(within(header()).getByRole('button'));
    await waitFor(() => expect(header()).toHaveAttribute('aria-sort', 'none'));
  });

  it('状態セル：選ぶと先に反映し、PATCH を版番号つきで送る', async () => {
    const { api, user: u } = setup('member', {
      [`PATCH /tasks/${TID}`]: () => ({
        ...task({ version: 6, status: { id: S3, name: '対応済み', isDone: false } }),
      }),
    });
    await ready();
    await u.click(
      screen.getByRole('button', { name: m.changeStatus('設計レビューの実施', '対応中') }),
    );
    await u.click(await screen.findByRole('menuitem', { name: /対応済み/ }));
    await waitFor(() => expect(api.calls('PATCH', `/tasks/${TID}`)).toHaveLength(1));
    expect(api.calls('PATCH', `/tasks/${TID}`)[0]?.body).toEqual({ version: 5, statusId: S3 });
    expect(
      await screen.findByRole('button', { name: m.changeStatus('設計レビューの実施', '対応済み') }),
    ).toBeInTheDocument();
  });

  it('状態の変更が 409：元の状態に戻し、ダイアログ。［最新を読み込む］で取り直す', async () => {
    const { api, user: u } = setup('member', {
      [`PATCH /tasks/${TID}`]: () =>
        problemResponse(409, 'VERSION_CONFLICT', conflictBody(task({ version: 6 }))),
    });
    await ready();
    await u.click(
      screen.getByRole('button', { name: m.changeStatus('設計レビューの実施', '対応中') }),
    );
    await u.click(await screen.findByRole('menuitem', { name: /完了/ }));
    const dialog = await screen.findByRole('alertdialog', {
      name: messages.common.conflict.title,
    });
    expect(dialog).toHaveTextContent(
      messages.common.conflict.operation(
        messages.tasks.kanban.moveOp('設計レビューの実施', '対応中', '完了'),
      ),
    );
    // 行は元の状態のまま
    expect(
      screen.getByRole('button', { name: m.changeStatus('設計レビューの実施', '対応中') }),
    ).toBeInTheDocument();
    const before = api.calls('GET', '/tasks').length;
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.reload }));
    await waitFor(() => expect(api.calls('GET', '/tasks').length).toBeGreaterThan(before));
  });

  it('閲覧者：状態の変更・［＋新規タスク］を出さない', async () => {
    setup('viewer');
    await ready();
    expect(
      screen.queryByRole('button', { name: new RegExp('の状態を変更') }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: m.create })).not.toBeInTheDocument();
    expect(screen.getAllByText('対応中').length).toBeGreaterThan(0);
  });

  it('アーカイブ中のプロジェクトのタスクは状態を変えられない（タスクの project.isArchived）', async () => {
    stubApi({
      ...baseRoutes('admin'),
      'GET /tasks': () =>
        listBody(ROWS().map((r) => ({ ...r, project: { ...r.project, isArchived: true } }))),
    });
    renderApp('/tasks');
    await ready();
    expect(
      screen.queryByRole('button', { name: new RegExp('の状態を変更') }),
    ).not.toBeInTheDocument();
  });

  it('参照できないプロジェクト・UUID でない値が URL にあっても一覧を出し、API へは整えた値だけを送る（RV3-002・RV3-011 ⑦）', async () => {
    const hidden = '9c9c9c9c-0000-4000-8000-000000000009';
    const many = Array.from(
      { length: 12 },
      (_, i) => `5b000000-0000-4000-8000-0000000000${10 + i}`,
    );
    const { api } = setup(
      'member',
      {},
      `/tasks?project=${PID},${hidden},not-a-uuid&plan=zzz,${U1}&actual=DROP%20TABLE&status=${S1},not-uuid,${many.join(',')}`,
    );
    await ready();
    const q = api.calls('GET', '/tasks')[0]?.query;
    expect(q?.getAll('projectId')).toEqual([PID]);
    expect(q?.getAll('plannedAssigneeId')).toEqual([U1]);
    expect(q?.has('actualAssigneeId')).toBe(false);
    // 今ある状態との積（存在しない UUID は落ちる）
    expect(q?.getAll('statusId')).toEqual([S1]);
  });

  it('プロジェクトの一覧が取れるまで待ってから取得する（参照できない ID だけのときは条件なし）', async () => {
    const hidden = '9c9c9c9c-0000-4000-8000-000000000009';
    const { api } = setup('member', {}, `/tasks?project=${hidden}`);
    await ready();
    expect(api.calls('GET', '/tasks')[0]?.query.has('projectId')).toBe(false);
  });

  /** 常に「見えている」と答える IntersectionObserver */
  function stubAlwaysVisibleObserver() {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
        observe() {
          this.cb([{ isIntersecting: true }]);
        }
        disconnect() {}
        unobserve() {}
      },
    );
  }
  const pagedRoutes = () => ({
    'GET /tasks': (req: { query: URLSearchParams }) =>
      req.query.get('offset') === '0'
        ? listBody(ROWS(), { total: 3000 })
        : listBody([], { total: 3000, offset: 2 }),
  });

  it('PC：ページ末尾の目印が最初から見えていても、続きを連続して読み込まない（RV3-020）', async () => {
    stubAlwaysVisibleObserver();
    const { api } = setup('member', pagedRoutes());
    await ready();
    await new Promise((r) => setTimeout(r, 300));
    expect(api.calls('GET', '/tasks')).toHaveLength(1);
    expect(screen.getByText(m.footer(2, 3000))).toBeInTheDocument();
  });

  it('スマートフォン：目印が見えたら続きを読む', async () => {
    setPhone(true);
    stubAlwaysVisibleObserver();
    const { api } = setup('member', pagedRoutes());
    await screen.findByRole('list', { name: m.tableLabel });
    await waitFor(() =>
      expect(api.calls('GET', '/tasks').some((r) => r.query.get('offset') === '2')).toBe(true),
    );
  });

  it('行数は総件数で伝える：aria-rowcount＝総件数＋1（RV3-022）', async () => {
    setup('member', { 'GET /tasks': () => listBody(ROWS(), { total: 3000 }) });
    expect(await ready()).toHaveAttribute('aria-rowcount', '3001');
  });

  it('プロジェクトの一覧が取れないとき：条件を外して表示し、知らせと［再読み込み］を出す（RV3-021）', async () => {
    let fail = true;
    const { api, user: u } = setup(
      'member',
      { 'GET /projects': () => (fail ? problemResponse(500, 'INTERNAL_ERROR') : baseProjects()) },
      `/tasks?project=${PID}`,
    );
    await ready();
    expect(
      await screen.findByText(
        messages.tasks.filter.loadFailed(messages.tasks.filter.loadFailedProjects),
      ),
    ).toBeInTheDocument();
    expect(api.calls('GET', '/tasks')[0]?.query.has('projectId')).toBe(false);
    fail = false;
    await u.click(screen.getByRole('button', { name: messages.common.reload }));
    await waitFor(() =>
      expect(
        screen.queryByText(
          messages.tasks.filter.loadFailed(messages.tasks.filter.loadFailedProjects),
        ),
      ).not.toBeInTheDocument(),
    );
  });

  it('設定が取れないとき：状態の条件を外して知らせる（RV3-021）', async () => {
    const { api } = setup(
      'member',
      { 'GET /settings': () => problemResponse(500, 'INTERNAL_ERROR') },
      `/tasks?status=${S1}`,
    );
    expect(
      await screen.findByText(
        messages.tasks.filter.loadFailed(messages.tasks.filter.loadFailedStatuses),
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/tasks').length).toBeGreaterThan(0));
    expect(api.calls('GET', '/tasks')[0]?.query.has('statusId')).toBe(false);
  });

  it('期間の開始が終了より後：骨組みを出し続けず、直すと表示する案内を出す（RV3-014）', async () => {
    const { api } = setup('member', {}, '/tasks?due=range:2026-12-31..2026-12-01');
    expect(await screen.findByText(messages.tasks.filter.rangeHint)).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: m.loading })).not.toBeInTheDocument();
    expect(api.calls('GET', '/tasks')).toHaveLength(0);
  });

  it('同じ行の状態変更が実行中は、その行のメニューを無効にし、版番号の古い 2 回目を送らない（RV3-005）', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { api, user: u } = setup('member', {
      [`PATCH /tasks/${TID}`]: async () => {
        await gate;
        return task({ version: 6, status: { id: S3, name: '対応済み', isDone: false } });
      },
    });
    await ready();
    await u.click(
      screen.getByRole('button', { name: m.changeStatus('設計レビューの実施', '対応中') }),
    );
    await u.click(await screen.findByRole('menuitem', { name: /対応済み/ }));
    const busyButton = await screen.findByRole('button', {
      name: m.changeStatus('設計レビューの実施', '対応済み'),
    });
    expect(busyButton).toBeDisabled();
    release();
    await waitFor(() => expect(api.calls('PATCH', `/tasks/${TID}`)).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: m.changeStatus('設計レビューの実施', '対応済み') }),
      ).toBeEnabled(),
    );
  });

  it('担当者の絞り込みは検索つきの複数選択で、先頭に「（未設定）」がある', async () => {
    const { api, user: u } = setup('member');
    await ready();
    const box = screen.getAllByLabelText(messages.tasks.filter.plan)[0] as HTMLElement;
    await u.click(box);
    const options = await screen.findAllByRole('option');
    expect(options[0]).toHaveTextContent(messages.tasks.assignee.unset);
    await u.click(options[0] as HTMLElement);
    await waitFor(() =>
      expect(
        api
          .calls('GET', '/tasks')
          .some((r) => r.query.getAll('plannedAssigneeId').join() === 'none'),
      ).toBe(true),
    );
  });

  it('仮想スクロール：大量の行でも描く行は一部だけ。行数は aria-rowcount で伝える（RV3-013）', async () => {
    const rows = Array.from({ length: 400 }, (_, i) =>
      listItem({
        id: `b2c3d4e5-0000-4000-8000-${String(i).padStart(12, '0')}`,
        no: i + 1,
        name: `行${i + 1}`,
      }),
    );
    setup('member', { 'GET /tasks': () => listBody(rows) });
    const table = await ready();
    expect(table).toHaveAttribute('aria-rowcount', '401');
    const rendered = within(table).getAllByRole('row').length;
    expect(rendered).toBeGreaterThan(1);
    expect(rendered).toBeLessThan(100);
  });

  it('空の表示：全体が0件／閲覧者／絞り込みの結果', async () => {
    setup('member', { 'GET /tasks': () => listBody([]) });
    expect(await screen.findByText(m.empty)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: m.create })).toBeInTheDocument();
    cleanup();
    setup('viewer', { 'GET /tasks': () => listBody([]) });
    expect(await screen.findByText(m.emptyNoAccess)).toBeInTheDocument();
    cleanup();
    setup('member', { 'GET /tasks': () => listBody([]) }, '/tasks?due=overdue');
    expect(await screen.findByText(m.emptyFiltered)).toBeInTheDocument();
  });

  it('取得の失敗：エラーと［再読み込み］', async () => {
    let fail = true;
    const { user: u } = setup('member', {
      'GET /tasks': () => (fail ? problemResponse(500, 'INTERNAL_ERROR') : listBody(ROWS())),
    });
    expect(await screen.findByText(m.loadFailed)).toBeInTheDocument();
    fail = false;
    await u.click(screen.getByRole('button', { name: messages.common.reload }));
    await ready();
  });

  it('続きの読み込み：総件数が行数より多いとき、続きを offset つきで取り、表示件数を出す', async () => {
    const { api, user: u } = setup('member', {
      'GET /tasks': (req) =>
        req.query.get('offset') === '0'
          ? listBody(ROWS(), { total: 3 })
          : listBody(
              [listItem({ id: 'c3d4e5f6-0000-4000-8000-000000000003', no: 3, name: '3つ目' })],
              { total: 3, offset: 2 },
            ),
    });
    await ready();
    expect(screen.getByText(m.footer(2, 3))).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: m.loadMore }));
    expect(await screen.findByText('3つ目')).toBeInTheDocument();
    expect(api.calls('GET', '/tasks').some((r) => r.query.get('offset') === '2')).toBe(true);
    expect(screen.getByText(m.footer(3, 3))).toBeInTheDocument();
  });

  it('タスク名を押すと右の枠で詳細を開き、背景の一覧は残る。キャンセルで一覧へ戻る', async () => {
    const { user: u } = setup('member');
    await ready();
    await u.click(
      screen.getAllByRole('link', { name: m.open('設計レビューの実施') })[0] as HTMLElement,
    );
    const drawer = await screen.findByRole('dialog', { name: messages.tasks.detail.titleEdit });
    expect(
      within(drawer).getByLabelText(
        `${messages.tasks.detail.label.name}${messages.common.requiredMark}`,
      ),
    ).toHaveValue('設計レビューの実施');
    // 背景の一覧はそのまま
    expect(screen.getByRole('table', { name: m.tableLabel, hidden: true })).toBeInTheDocument();
    await u.click(within(drawer).getByRole('button', { name: messages.tasks.detail.cancel }));
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: messages.tasks.detail.titleEdit }),
      ).not.toBeInTheDocument(),
    );
    await ready();
  });

  it('［最新の情報に更新］で取り直す', async () => {
    const { api, user: u } = setup('member');
    await ready();
    const before = api.calls('GET', '/tasks').length;
    await u.click(screen.getByRole('button', { name: messages.tasks.refresh }));
    await waitFor(() => expect(api.calls('GET', '/tasks').length).toBeGreaterThan(before));
  });

  it('スマートフォン：カード行に切り替え、並べ替えと絞り込みの入口を出す', async () => {
    setPhone(true);
    setup('member');
    const list = await screen.findByRole('list', { name: m.tableLabel });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.tasks.filter.label })).toBeInTheDocument();
    expect(screen.getByLabelText(m.sortLabel)).toBeInTheDocument();
  });
});
