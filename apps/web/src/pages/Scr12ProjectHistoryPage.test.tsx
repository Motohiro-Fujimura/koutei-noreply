import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '../features/history/types';
import { groupRows } from './Scr12ProjectHistoryPage';
import { messages } from '../messages';
import type { Role } from '../shared';
import { baseRoutes, PID, projectsBody, TID, U2 } from '../test/taskFixtures';
import { problemResponse, renderApp, setPhone, stubApi, type ApiHandler } from '../test/helpers';

/** SCR-12 プロジェクトの変更履歴（設計 7.12・DES-016。API #40） */
const m = messages.projectHistory;
const h = messages.history;
const PATH = `/projects/${PID}/history`;
const T2 = 'b2c3d4e5-0000-4000-8000-000000000002';

let seq = 0;
function entry(over: Partial<HistoryEntry> = {}): HistoryEntry {
  seq += 1;
  return {
    id: seq,
    batchId: `b${seq}`,
    occurredAt: '2026-11-14T10:32:08+09:00',
    actor: { id: U2, displayName: '担当者B' },
    operation: 'update',
    entity: { type: 'task', id: TID, name: '設計レビュー', isDeleted: false },
    field: 'status',
    oldValue: '対応中',
    newValue: '完了',
    importId: null,
    importTaskCount: null,
    ...over,
  };
}

const blank = { field: null, oldValue: null, newValue: null } as const;

const page = (items: HistoryEntry[], over: Record<string, unknown> = {}) => ({
  items,
  total: items.length,
  limit: 100,
  offset: 0,
  ...over,
});

function setup(role: Role, routes: Record<string, ApiHandler> = {}, path = PATH) {
  const api = stubApi({
    ...baseRoutes(role),
    [`GET /projects/${PID}`]: () => projectsBody().items[0] as object,
    [`GET /projects/${PID}/history`]: () => page([entry()]),
    ...routes,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}

beforeEach(() => setPhone(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-12 プロジェクトの変更履歴', () => {
  it('管理者以外は権限なし（SCR-E）。履歴は取りに行かない', async () => {
    const { api } = setup('member');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.forbidden.title }),
    ).toBeInTheDocument();
    expect(api.calls('GET', `/projects/${PID}/history`)).toHaveLength(0);
  });

  it('管理者：見出しにプロジェクト名、表、削除済みのバッジ、タスクへのリンク、100件ずつ', async () => {
    const { api } = setup('admin', {
      [`GET /projects/${PID}/history`]: () =>
        page([
          entry({
            operation: 'delete',
            entity: { type: 'task', id: T2, name: '消したタスク', isDeleted: false },
            ...blank,
          }),
          entry(),
          entry({
            operation: 'create',
            entity: { type: 'process', id: 'p1', name: '設計', isDeleted: false },
            ...blank,
          }),
        ]),
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: m.title('基幹システム更新') }),
    ).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: h.tableLabel });
    const heads = within(table)
      .getAllByRole('columnheader')
      .map((c) => c.textContent);
    expect(heads).toEqual(Object.values(m.cols));
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(m.deleted);
    expect(within(rows[0] as HTMLElement).queryByRole('link')).toBeNull();
    expect(
      within(rows[1] as HTMLElement).getByRole('link', { name: m.openTask('設計レビュー') }),
    ).toHaveAttribute('href', `/tasks/${TID}`);
    expect(rows[1]).toHaveTextContent('対応中');
    expect(rows[1]).toHaveTextContent('完了');
    expect(rows[2]).toHaveTextContent(h.entityProcess('設計'));
    const q = api.calls('GET', `/projects/${PID}/history`)[0]?.query;
    expect(q?.get('limit')).toBe('100');
    expect(q?.get('offset')).toBe('0');
    expect(q?.has('from')).toBe(false);
  });

  it('伏せ字（API が返す文）はそのまま文字として出す', async () => {
    setup('admin', {
      [`GET /projects/${PID}/history`]: () =>
        page([
          entry({
            field: 'memo',
            oldValue: '（管理者が伏せ字にしました）',
            newValue: '新しいメモ',
          }),
        ]),
    });
    await screen.findByRole('table', { name: h.tableLabel });
    expect(screen.getByText('（管理者が伏せ字にしました）')).toBeInTheDocument();
  });

  it('CSV 取り込みの行は1行にまとめ、［内訳］で開く', async () => {
    const mk = (name: string) =>
      entry({
        operation: 'import',
        importId: 'imp-1',
        entity: { type: 'task', id: T2, name, isDeleted: false },
        ...blank,
      });
    const { user: u } = setup('admin', {
      [`GET /projects/${PID}/history`]: () => page([mk('タスクA'), mk('タスクB'), entry()]),
    });
    const table = await screen.findByRole('table', { name: h.tableLabel });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(table).toHaveTextContent(m.importRow(2));
    expect(screen.queryByText('タスクA')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: m.breakdown }));
    expect(screen.getByText('タスクA')).toBeInTheDocument();
  });

  it('期間・操作で絞り込む。開始が終了より後なら送らず文言を出す', async () => {
    const { api, user: u } = setup('admin');
    await screen.findByRole('table', { name: h.tableLabel });
    const to = screen.getByLabelText(m.to);
    await u.type(screen.getByLabelText(m.from), '2026-11-10');
    await u.type(to, '2026-11-01');
    await u.click(screen.getByRole('button', { name: m.search }));
    expect(await screen.findByRole('alert')).toHaveTextContent(m.rangeOrder);
    expect(api.calls('GET', `/projects/${PID}/history`)).toHaveLength(1);
    await u.clear(to);
    await u.type(to, '2026-11-14');
    await u.selectOptions(screen.getByLabelText(m.operation), 'delete');
    await u.click(screen.getByRole('button', { name: m.search }));
    await waitFor(() => expect(api.calls('GET', `/projects/${PID}/history`)).toHaveLength(2));
    const q = api.calls('GET', `/projects/${PID}/history`)[1]?.query;
    expect(q?.get('from')).toBe('2026-11-10');
    expect(q?.get('to')).toBe('2026-11-14');
    expect(q?.get('operation')).toBe('delete');
  });

  it('空：条件なしは「まだありません」、条件ありは「条件に合う履歴がありません」', async () => {
    const { user: u } = setup('admin', { [`GET /projects/${PID}/history`]: () => page([]) });
    expect(await screen.findByText(m.emptyNoFilter)).toBeInTheDocument();
    await u.selectOptions(screen.getByLabelText(m.operation), 'update');
    await u.click(screen.getByRole('button', { name: m.search }));
    expect(await screen.findByText(m.empty)).toBeInTheDocument();
  });

  it('取得の失敗（再読み込み）と、続きの読み込み（offset）', async () => {
    let fail = true;
    const { api, user: u } = setup('admin', {
      [`GET /projects/${PID}/history`]: (req) =>
        fail
          ? problemResponse(500, 'INTERNAL_ERROR')
          : page([entry()], { total: 2, offset: Number(req.query.get('offset')) }),
    });
    expect(await screen.findByText(m.loadFailed)).toBeInTheDocument();
    fail = false;
    await u.click(screen.getByRole('button', { name: messages.common.reload }));
    await u.click(await screen.findByRole('button', { name: h.more }));
    await waitFor(() =>
      expect(
        api.calls('GET', `/projects/${PID}/history`).some((r) => r.query.get('offset') === '1'),
      ).toBe(true),
    );
  });

  it('スマートフォン（管理者）：閲覧のみ。カードで出し、絞り込みはシートに入れる', async () => {
    setPhone(true);
    const { user: u } = setup('admin');
    const list = await screen.findByRole('list', { name: h.tableLabel });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(m.from)).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: m.filterSheet }));
    expect(await screen.findByLabelText(m.from)).toBeInTheDocument();
  });

  it('UUID でない識別子：見つからない旨。API は呼ばない', async () => {
    const { api } = setup('admin', {}, '/projects/p1/history');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.notFound.title }),
    ).toBeInTheDocument();
    expect(api.requests.filter((r) => r.path.startsWith('/projects/p1'))).toHaveLength(0);
  });

  it('操作者の絞り込み：候補は既存のユーザー一覧。選ぶと actorId を送る（W5-18）', async () => {
    const { api, user: u } = setup('admin');
    await screen.findByRole('table', { name: h.tableLabel });
    const select = screen.getByLabelText(m.actor);
    await waitFor(() => expect(select).toBeEnabled());
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([m.actorAll, '担当者A', '担当者B']);
    expect(api.calls('GET', `/projects/${PID}/history`)[0]?.query.has('actorId')).toBe(false);
    await u.selectOptions(select, U2);
    await u.click(screen.getByRole('button', { name: m.search }));
    await waitFor(() => expect(api.calls('GET', `/projects/${PID}/history`)).toHaveLength(2));
    expect(api.calls('GET', `/projects/${PID}/history`)[1]?.query.get('actorId')).toBe(U2);
  });

  it('ユーザー一覧が読めなくても履歴は見られる（操作者の絞り込みだけ使えない旨）', async () => {
    setup('admin', { 'GET /users/directory': () => problemResponse(500, 'INTERNAL_ERROR') });
    expect(await screen.findByRole('table', { name: h.tableLabel })).toBeInTheDocument();
    expect(await screen.findByText(m.actorsFailed)).toBeInTheDocument();
  });

  it('削除済みのバッジ：後から削除されたタスクの、削除でない行にも付く（entity.isDeleted）', async () => {
    setup('admin', {
      [`GET /projects/${PID}/history`]: () =>
        page([
          entry({ entity: { type: 'task', id: T2, name: '後で消えた', isDeleted: true } }),
          entry({ entity: { type: 'task', id: TID, name: '生きている', isDeleted: false } }),
        ]),
    });
    const table = await screen.findByRole('table', { name: h.tableLabel });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent(m.deleted);
    expect(within(rows[0] as HTMLElement).queryByRole('link')).toBeNull();
    expect(rows[1]).not.toHaveTextContent(m.deleted);
    expect(within(rows[1] as HTMLElement).getByRole('link')).toBeInTheDocument();
  });

  it('CSV 取り込みの N は importTaskCount（読み込み済みの件数ではない）。一部のときは［内訳］に注記', async () => {
    const mk = (name: string) =>
      entry({
        operation: 'import',
        importId: 'imp-1',
        importTaskCount: 5000,
        entity: { type: 'task', id: T2, name, isDeleted: false },
        ...blank,
      });
    const { user: u } = setup('admin', {
      [`GET /projects/${PID}/history`]: () => page([mk('タスクA'), mk('タスクB')], { total: 5000 }),
    });
    const table = await screen.findByRole('table', { name: h.tableLabel });
    expect(table).toHaveTextContent('CSV 取り込み（5,000件を登録）');
    await u.click(screen.getByRole('button', { name: m.breakdown }));
    expect(table).toHaveTextContent(m.breakdownPartial(2, 5000));
    expect(screen.getByText('タスクA')).toBeInTheDocument();
  });

  it('CSV 取り込みを全部読み込んだ：内訳の注記は出さない', async () => {
    const mk = (name: string) =>
      entry({
        operation: 'import',
        importId: 'imp-1',
        importTaskCount: 2,
        entity: { type: 'task', id: T2, name, isDeleted: false },
        ...blank,
      });
    const { user: u } = setup('admin', {
      [`GET /projects/${PID}/history`]: () => page([mk('タスクA'), mk('タスクB')]),
    });
    const table = await screen.findByRole('table', { name: h.tableLabel });
    expect(table).toHaveTextContent(m.importRow(2));
    await u.click(screen.getByRole('button', { name: m.breakdown }));
    expect(table).not.toHaveTextContent('読み込み済みの');
  });

  it('大きな取り込みの直後（最後のページが取り込みの行だけで続きがある）：取り込み以外で絞る案内を出す（RV5-002 の残り）', async () => {
    const mk = (name: string) =>
      entry({
        operation: 'import',
        importId: 'imp-1',
        importTaskCount: 5000,
        entity: { type: 'task', id: T2, name, isDeleted: false },
        ...blank,
      });
    setup('admin', {
      [`GET /projects/${PID}/history`]: () => page([mk('タスクA'), mk('タスクB')], { total: 5100 }),
    });
    await screen.findByRole('table', { name: h.tableLabel });
    expect(screen.getByText(m.importRunsOn)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: h.more })).toBeInTheDocument();
  });

  it('案内は、最後のページに取り込み以外の行がある・続きがない・「取り込み」で絞っているときは出さない', async () => {
    const imp = entry({
      operation: 'import',
      importId: 'imp-1',
      importTaskCount: 1,
      entity: { type: 'task', id: T2, name: 'タスクA', isDeleted: false },
      ...blank,
    });
    // 取り込み以外の行が混ざっている
    setup('admin', {
      [`GET /projects/${PID}/history`]: () => page([imp, entry()], { total: 500 }),
    });
    await screen.findByRole('table', { name: h.tableLabel });
    expect(screen.queryByText(m.importRunsOn)).not.toBeInTheDocument();
    cleanup();
    // 続きがない（全件を読み込んだ）
    setup('admin', { [`GET /projects/${PID}/history`]: () => page([imp]) });
    await screen.findByRole('table', { name: h.tableLabel });
    expect(screen.queryByText(m.importRunsOn)).not.toBeInTheDocument();
  });

  it('groupRows：同じ取り込みだけをまとめ、ほかは順序を保つ', () => {
    const rows = groupRows([
      entry({ operation: 'import', importId: 'x' }),
      entry(),
      entry({ operation: 'import', importId: 'x' }),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['import', 'entry']);
  });
});
