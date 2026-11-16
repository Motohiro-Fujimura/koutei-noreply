import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncPlan } from '../features/sync/applySync';
import type { UseSyncPollOptions } from '../features/sync/useSyncPoll';
import { messages } from '../messages';
import { baseRoutes, kanbanBody } from '../test/taskFixtures';
import { renderApp, setPhone, stubApi } from '../test/helpers';

// 変更確認のポーリング本体は useSyncPoll の試験で確かめる。ここでは、かんばんが渡す値と reflect の動きを確かめる
const captured: { opts: UseSyncPollOptions | null } = { opts: null };
vi.mock('../features/sync/useSyncPoll', () => ({
  useSyncPoll: (opts: UseSyncPollOptions) => {
    captured.opts = opts;
  },
}));

const NO_PLAN = {} as SyncPlan;

beforeEach(() => {
  setPhone(false);
  captured.opts = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-07 かんばん：他の利用者の変更の自動反映（設計 5.3・7.7.5）', () => {
  it('ビューの cursor を変更確認に渡し、ドラッグしていなければ保留しない', async () => {
    stubApi({ ...baseRoutes('member'), 'GET /views/kanban': () => kanbanBody() });
    renderApp('/kanban');
    await screen.findByRole('heading', { level: 1, name: messages.tasks.kanban.title });
    await screen.findByText('タスク1');
    expect(captured.opts?.cursor).toBe(10);
    expect(captured.opts?.hold).toBe(false);
  });

  it('変わったカードを強調し、「他の利用者の変更を N 件反映しました」を読み上げる', async () => {
    let body = kanbanBody();
    stubApi({ ...baseRoutes('member'), 'GET /views/kanban': () => body });
    renderApp('/kanban');
    await screen.findByText('タスク1');
    body = kanbanBody();
    const first = body.columns[0]?.cards[0];
    if (first) first.name = 'タスク1（更新）';
    await act(async () => {
      await captured.opts?.reflect(
        { taskIds: ['t1'], deletedTaskIds: [], wholesale: false },
        NO_PLAN,
      );
    });
    const card = (await screen.findByText('タスク1（更新）')).closest('li');
    expect(card).toHaveClass('card-changed');
    expect(await screen.findByText(messages.sync.reflected(1))).toBeInTheDocument();
  });

  it('全部取り直すとき（wholesale）は強調も読み上げもしない', async () => {
    let body = kanbanBody();
    stubApi({ ...baseRoutes('member'), 'GET /views/kanban': () => body });
    renderApp('/kanban');
    await screen.findByText('タスク1');
    body = kanbanBody();
    await act(async () => {
      await captured.opts?.reflect(
        { taskIds: ['t1'], deletedTaskIds: [], wholesale: true },
        NO_PLAN,
      );
    });
    expect(screen.queryByText(messages.sync.reflected(1))).not.toBeInTheDocument();
    expect(document.querySelector('.card-changed')).toBeNull();
  });
});
