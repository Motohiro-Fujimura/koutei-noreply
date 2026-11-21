import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, HistoryPage } from '../features/history/types';
import { messages } from '../messages';
import type { Role } from '../shared';
import { baseRoutes, listBody, task, TID, U1, U2 } from '../test/taskFixtures';
import {
  enter,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

const t = messages.tasks.detail;
const h = messages.history;
const sm = messages.sync;

const entry = (id: number, over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id,
  batchId: `b${id}`,
  occurredAt: '2026-11-14T10:32:08+09:00',
  actor: { id: U2, displayName: '担当者B' },
  operation: 'update',
  entity: { type: 'task', id: TID, name: '設計レビューの実施', isDeleted: false },
  field: 'status',
  oldValue: '対応中',
  newValue: '対応済み',
  importId: null,
  importTaskCount: null,
  ...over,
});

const page = (items: HistoryEntry[], total = items.length, offset = 0): HistoryPage => ({
  items,
  total,
  limit: 50,
  offset,
});

function setup(role: Role, routes: Record<string, ApiHandler> = {}, path = `/tasks/${TID}`) {
  const api = stubApi({
    ...baseRoutes(role),
    [`GET /tasks/${TID}`]: () => task(),
    'GET /tasks': () => listBody([]),
    [`GET /tasks/${TID}/history`]: () =>
      page([
        entry(3, { field: 'memo', oldValue: null, newValue: '再確認が必要' }),
        entry(2),
        entry(1, { operation: 'create', field: null, oldValue: null, newValue: null }),
      ]),
    ...routes,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}
const ready = () => screen.findByLabelText(`${t.label.name}${messages.common.requiredMark}`);
const openHistory = async (u: ReturnType<typeof userEvent.setup>) =>
  u.click(await screen.findByRole('tab', { name: new RegExp(h.tabHistory(null).slice(0, 4)) }));

beforeEach(() => setPhone(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-09 変更履歴タブ（#39。設計 7.9.5）', () => {
  it('編集には「内容」「変更履歴（件数）」のタブを出し、登録（新規）には出さない', async () => {
    setup('member');
    await ready();
    expect(await screen.findByRole('tab', { name: h.tabDetail })).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: h.tabHistory(3) })).toBeInTheDocument();
    cleanup();
    setup('member', {}, '/tasks/new');
    await ready();
    expect(screen.queryByRole('tab', { name: h.tabDetail })).not.toBeInTheDocument();
  });

  it('新しい順に、日時（秒まで）・操作者・操作・項目・前 → 後を出す。登録は項目なし', async () => {
    const { user, api } = setup('member');
    await ready();
    await openHistory(user);
    const table = await screen.findByRole('table', { name: h.tableLabel });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(1 + 3);
    expect(rows[1]).toHaveTextContent('2026/11/14 10:32:08');
    expect(rows[1]).toHaveTextContent('担当者B');
    expect(rows[1]).toHaveTextContent('変更');
    expect(rows[1]).toHaveTextContent('メモ');
    expect(rows[2]).toHaveTextContent('状態');
    // 変更前・変更後は別の列（設計 7.9.5。RV4-013）
    const cells = within(rows[2] as HTMLElement).getAllByRole('cell');
    expect(cells.map((c) => c.textContent)).toEqual([
      '2026/11/14 10:32:08',
      '担当者B',
      '変更',
      '状態',
      '対応中',
      '対応済み',
    ]);
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual([
      h.cols.at,
      h.cols.actor,
      h.cols.operation,
      h.cols.field,
      h.cols.before,
      h.cols.after,
    ]);
    expect(rows[3]).toHaveTextContent('登録');
    expect(rows[3]).toHaveTextContent(h.none);
    expect(api.calls('GET', `/tasks/${TID}/history`)[0]?.query.get('limit')).toBe('50');
    // 内容のタブの入力は消えない（タブを切り替えても作り直さない）
    expect(screen.getByLabelText(`${t.label.name}${messages.common.requiredMark}`)).toHaveValue(
      '設計レビューの実施',
    );
  });

  it('メモは差分ではなく前後の全文を折りたたみで出す。長い値は省略して［全文］で開く', async () => {
    const long = 'あ'.repeat(100);
    const { user } = setup('member', {
      [`GET /tasks/${TID}/history`]: () =>
        page([
          entry(2, { field: 'memo', oldValue: '前のメモ', newValue: '後のメモ' }),
          entry(1, { field: 'name', oldValue: long, newValue: '短い' }),
        ]),
    });
    await ready();
    await openHistory(user);
    const table = await screen.findByRole('table', { name: h.tableLabel });
    const memoRow = within(table).getAllByRole('row')[1] as HTMLElement;
    expect(within(memoRow).getByText(h.memoBoth)).toBeInTheDocument();
    expect(memoRow).toHaveTextContent('前のメモ');
    expect(memoRow).toHaveTextContent('後のメモ');
    const nameRow = within(table).getAllByRole('row')[2] as HTMLElement;
    expect(nameRow).toHaveTextContent(`${'あ'.repeat(60)}…`);
    await user.click(within(nameRow).getByRole('button', { name: h.showFull }));
    expect(nameRow).toHaveTextContent('あ'.repeat(100));
    expect(within(nameRow).getByRole('button', { name: h.hideFull })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('伏せ字（API が返す「（管理者が伏せ字にしました）」）は、メモでも他の項目でもそのまま文字として出す（SEC-093 ②）', async () => {
    const redacted = '（管理者が伏せ字にしました）';
    const { user } = setup('member', {
      [`GET /tasks/${TID}/history`]: () =>
        page([
          entry(2, { field: 'memo', oldValue: redacted, newValue: '書き直したメモ' }),
          entry(1, { field: 'name', oldValue: redacted, newValue: redacted }),
        ]),
    });
    await ready();
    await openHistory(user);
    const table = await screen.findByRole('table', { name: h.tableLabel });
    const memoRow = within(table).getAllByRole('row')[1] as HTMLElement;
    expect(memoRow).toHaveTextContent(redacted);
    expect(memoRow).toHaveTextContent('書き直したメモ');
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent(redacted);
    // 特別な見た目・操作は付けない（［全文］のボタンも出ない短い文）
    expect(within(table).queryByRole('button', { name: h.showFull })).not.toBeInTheDocument();
  });

  it('50件ずつ。［さらに表示］で続き（offset）を読み、「N / 全件」を出す', async () => {
    const first = Array.from({ length: 50 }, (_, i) => entry(200 - i));
    const second = Array.from({ length: 20 }, (_, i) => entry(100 - i));
    const { user, api } = setup('member', {
      [`GET /tasks/${TID}/history`]: (req) =>
        req.query.get('offset') === '50' ? page(second, 70, 50) : page(first, 70, 0),
    });
    await ready();
    await openHistory(user);
    expect(await screen.findByText(h.count(50, 70))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: h.more }));
    expect(await screen.findByText(h.count(70, 70))).toBeInTheDocument();
    const calls = api.calls('GET', `/tasks/${TID}/history`);
    expect(calls.map((c) => c.query.get('offset'))).toEqual(['0', '50']);
    expect(screen.queryByRole('button', { name: h.more })).not.toBeInTheDocument();
  });

  it('読み込みに失敗したら再読み込みできる', async () => {
    let n = 0;
    const { user } = setup('member', {
      [`GET /tasks/${TID}/history`]: () =>
        n++ < 2 ? problemResponse(500, 'INTERNAL_ERROR') : page([entry(1)]),
    });
    await ready();
    await openHistory(user);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(h.loadFailed);
    await user.click(within(alert).getByRole('button', { name: messages.common.reload }));
    expect(await screen.findByRole('table', { name: h.tableLabel })).toBeInTheDocument();
  });

  it('閲覧者にも見せる（権限表 #39：メンバーなら全員）。担当者の名前は表示名のまま・文字として出す', async () => {
    const evil = '<img src=x onerror="window.__h=1">';
    const { user } = setup('viewer', {
      [`GET /tasks/${TID}/history`]: () =>
        page([
          entry(1, {
            field: 'plannedAssignee',
            oldValue: null,
            newValue: evil,
            actor: { id: U1, displayName: '担当者A' },
          }),
        ]),
    });
    await screen.findByRole('tab', { name: h.tabDetail });
    await openHistory(user);
    const table = await screen.findByRole('table', { name: h.tableLabel });
    expect(within(table).getByText(evil)).toBeInTheDocument();
    expect(within(table).getByText(h.empty_value)).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('スマートフォン：1件ごとに「日時・操作者・操作」の下に「項目：前 → 後」を積む', async () => {
    setPhone(true);
    const { user } = setup('member');
    await ready();
    await openHistory(user);
    const list = await screen.findByRole('list', { name: h.tableLabel });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[1]).toHaveTextContent('2026/11/14 10:32:08 担当者B 変更');
    expect(items[1]).toHaveTextContent('状態：対応中 → 対応済み');
    expect(screen.queryByRole('table', { name: h.tableLabel })).not.toBeInTheDocument();
  });
});

describe('SCR-09 他の人の更新・削除の知らせ（設計 5.3。変更確認で取り直したとき）', () => {
  it('版が進んでいたら「このタスクは○○さんが…更新しました」を出し、入力は消さない。［最新を読み込む］で入れ替える', async () => {
    let current = task();
    const { user, client } = setup('member', { [`GET /tasks/${TID}`]: () => current });
    await ready();
    const name = screen.getByLabelText(`${t.label.name}${messages.common.requiredMark}`, {
      exact: true,
    });
    await user.clear(name);
    await enter(user, name, '入力中の名前');

    current = task({
      version: 6,
      name: '他の人が付けた名前',
      lastUpdatedBy: { id: U1, displayName: '担当者C' },
      updatedAt: '2026-11-14T10:33:00+09:00',
    });
    await act(() => client.invalidateQueries({ queryKey: ['task', TID] }));
    const band = await screen.findByTestId('task-updated-band');
    expect(band).toHaveTextContent(
      'このタスクは 担当者C さんが 2026/11/14 10:33 に更新しました。保存すると競合します。',
    );
    expect(name).toHaveValue('入力中の名前');

    await user.click(within(band).getByRole('button', { name: sm.loadLatest }));
    await waitFor(() => expect(name).toHaveValue('他の人が付けた名前'));
    expect(screen.queryByTestId('task-updated-band')).not.toBeInTheDocument();
  });

  it('版が同じなら出さない', async () => {
    const { client } = setup('member');
    await ready();
    await act(() => client.invalidateQueries({ queryKey: ['task', TID] }));
    expect(screen.queryByTestId('task-updated-band')).not.toBeInTheDocument();
  });

  it('削除されていた（404）ら「このタスクは削除されました」、保存は無効にして［閉じる］だけにする（入力は残す）', async () => {
    let gone = false;
    const { user, client } = setup('member', {
      [`GET /tasks/${TID}`]: () => (gone ? problemResponse(404, 'NOT_FOUND') : task()),
    });
    await ready();
    const name = screen.getByLabelText(`${t.label.name}${messages.common.requiredMark}`, {
      exact: true,
    });
    await user.clear(name);
    await enter(user, name, '入力中の名前');
    gone = true;
    await act(() => client.invalidateQueries({ queryKey: ['task', TID] }));
    expect(await screen.findByText(new RegExp(sm.taskDeleted))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.save })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.close })).toBeInTheDocument();
    // 入力した内容は、読み取りの表示として残る
    expect(screen.getByText('入力中の名前')).toBeInTheDocument();
  });
});
