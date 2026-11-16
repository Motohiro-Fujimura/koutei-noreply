import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncPlan } from '../features/sync/applySync';
import type { UseSyncPollOptions } from '../features/sync/useSyncPoll';
import { messages } from '../messages';
import { baseRoutes, listBody, listItem, S2, S4, TID } from '../test/taskFixtures';
import { renderApp, setPhone, stubApi } from '../test/helpers';

// 変更確認のポーリング本体（useSyncPoll）は別の試験で確かめる。ここでは、画面が受け取る reflect の動きを確かめる
const captured: { opts: UseSyncPollOptions | null } = { opts: null };
vi.mock('../features/sync/useSyncPoll', () => ({
  useSyncPoll: (opts: UseSyncPollOptions) => {
    captured.opts = opts;
  },
}));

const m = messages.tasks.list;
const sm = messages.sync;
const OTHER = 'b2c3d4e5-0000-4000-8000-000000000002';
const NO_PLAN = {} as SyncPlan;

const tableReady = () => screen.findByRole('table', { name: m.tableLabel });

const rows = (names: { a: string; b?: string | null }) =>
  [
    listItem({
      id: TID,
      no: 1,
      name: names.a,
      status: { id: S2, name: '対応中', isDone: false },
    }),
    names.b === null
      ? null
      : listItem({
          id: OTHER,
          no: 2,
          name: names.b ?? '二つ目の作業',
          status: { id: S4, name: '完了', isDone: true },
        }),
  ].filter((r) => r !== null);

beforeEach(() => {
  setPhone(false);
  captured.opts = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-06 一覧：他の利用者の変更の自動反映（設計 5.3・7.6.5）', () => {
  it('ビューの cursor と、表示中のプロジェクトを変更確認に渡す', async () => {
    stubApi({
      ...baseRoutes('member'),
      'GET /tasks': () => listBody(rows({ a: '一つ目' }), { cursor: 42 }),
    });
    renderApp('/tasks');
    await tableReady();
    expect(captured.opts?.cursor).toBe(42);
  });

  it('変わった行を強調し、「他の利用者の変更を N 件反映しました」を読み上げる', async () => {
    let body = listBody(rows({ a: '一つ目' }));
    stubApi({ ...baseRoutes('member'), 'GET /tasks': () => body });
    renderApp('/tasks');
    await tableReady();

    body = listBody(rows({ a: '一つ目（更新）' }));
    await act(async () => {
      await captured.opts?.reflect(
        { taskIds: [TID], deletedTaskIds: [], wholesale: false },
        NO_PLAN,
      );
    });
    const link = await screen.findByRole('link', { name: m.open('一つ目（更新）') });
    expect(link.closest('tr')).toHaveClass('row-changed');
    expect(await screen.findByText(sm.reflected(1))).toBeInTheDocument();
  });

  it('条件から外れた行は消さず、「条件に合わなくなりました」の印を付けて残す。［最新の情報に更新］で消える', async () => {
    let body = listBody(rows({ a: '一つ目' }));
    stubApi({ ...baseRoutes('member'), 'GET /tasks': () => body });
    const { user } = Object.assign(renderApp('/tasks'), { user: userEvent.setup() });
    await tableReady();
    expect(screen.getByText('二つ目の作業')).toBeInTheDocument();

    // 他の人の変更で、2行目が条件から外れた（取り直しの結果に出てこない）
    body = listBody(rows({ a: '一つ目' }).slice(0, 1));
    await act(async () => {
      await captured.opts?.reflect(
        { taskIds: [OTHER], deletedTaskIds: [], wholesale: false },
        NO_PLAN,
      );
    });
    const gone = (await screen.findByText('二つ目の作業')).closest('tr');
    expect(gone).not.toBeNull();
    expect(within(gone as HTMLElement).getByText(sm.outOfFilter)).toBeInTheDocument();
    expect(gone).toHaveClass('row-gone');
    expect(await screen.findByText(sm.reflected(1))).toBeInTheDocument();

    // 利用者が操作する（最新の情報に更新）と消える
    await user.click(screen.getByRole('button', { name: messages.tasks.refresh }));
    await vi.waitFor(() => expect(screen.queryByText('二つ目の作業')).not.toBeInTheDocument());
  });

  it('削除された行は「削除されました」の印で残す', async () => {
    let body = listBody(rows({ a: '一つ目' }));
    stubApi({ ...baseRoutes('member'), 'GET /tasks': () => body });
    renderApp('/tasks');
    await tableReady();
    body = listBody(rows({ a: '一つ目', b: null }));
    await act(async () => {
      await captured.opts?.reflect(
        { taskIds: [], deletedTaskIds: [OTHER], wholesale: false },
        NO_PLAN,
      );
    });
    const gone = (await screen.findByText('二つ目の作業')).closest('tr') as HTMLElement;
    expect(within(gone).getByText(sm.deletedRow)).toBeInTheDocument();
  });

  it('全部取り直すとき（wholesale）は、印も強調もつけず、件数も言わない', async () => {
    let body = listBody(rows({ a: '一つ目' }));
    stubApi({ ...baseRoutes('member'), 'GET /tasks': () => body });
    renderApp('/tasks');
    await tableReady();
    body = listBody(rows({ a: '一つ目', b: null }));
    await act(async () => {
      await captured.opts?.reflect({ taskIds: [], deletedTaskIds: [], wholesale: true }, NO_PLAN);
    });
    await vi.waitFor(() => expect(screen.queryByText('二つ目の作業')).not.toBeInTheDocument());
    expect(screen.queryByText(sm.outOfFilter)).not.toBeInTheDocument();
  });
});
