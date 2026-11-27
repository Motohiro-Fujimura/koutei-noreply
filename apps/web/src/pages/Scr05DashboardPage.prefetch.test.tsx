import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardResponse } from '../features/dashboard/types';
import { messages } from '../messages';
import { baseRoutes, PID, S2, U1 } from '../test/taskFixtures';
import { renderApp, setPhone, stubApi } from '../test/helpers';

const m = messages.dashboard;

const DASHBOARD: DashboardResponse = {
  cursor: 20,
  today: '2026-11-14',
  dueSoonDays: 3,
  overdue: {
    count: 1,
    items: [
      {
        id: 't1',
        project: { id: PID, name: '基幹システム更新' },
        name: '遅れた作業',
        plannedEndDate: '2026-11-01',
        status: { id: S2, name: '対応中', isDone: false },
        plannedAssignee: { id: U1, displayName: '担当者A' },
        actualAssignee: null,
      },
    ],
  },
  dueSoon: { count: 0, items: [] },
  projects: [
    {
      id: PID,
      name: '基幹システム更新',
      category: { id: 'c1', name: '新規開発' },
      taskCount: 1,
      progressPercent: 0,
      overdueCount: 1,
      statusCounts: [{ statusId: S2, statusName: '対応中', count: 1 }],
    },
  ],
};

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

describe('SCR-05 状態の設定の取得の順（BUG-008・NFR-001）', () => {
  it('/settings は /views/dashboard の応答を待たずに取り始め、本体が出たあとに取り直さない', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const api = stubApi({
      ...baseRoutes('member'),
      'GET /views/dashboard': async () => {
        await held;
        return DASHBOARD;
      },
    });
    renderApp('/');

    // ダッシュボードの応答がまだ届かないうちに、設定の取得が始まっている（直列に並ばない）
    await waitFor(() => expect(api.calls('GET', '/views/dashboard')).toHaveLength(1));
    await waitFor(() => expect(api.calls('GET', '/settings')).toHaveLength(1));
    expect(screen.getByRole('status', { name: m.loading })).toBeInTheDocument();

    release();
    expect(await screen.findByText('遅れた作業')).toBeInTheDocument();
    // 本体（状態の色・完了扱いを使う）が出ても、設定を取り直さない
    expect(api.calls('GET', '/settings')).toHaveLength(1);
  });
});
