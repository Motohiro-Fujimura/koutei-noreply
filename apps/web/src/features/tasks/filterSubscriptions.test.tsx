import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PID, projectsBody, S1, SETTINGS } from '../../test/taskFixtures';
import { SETTINGS_KEY } from '../settings/api';
import { projectsQuery } from './api';
import { useContextFilters } from './useContextFilters';
import { useTaskFilters } from './useTaskFilters';
import { ViewParamsContext } from './viewContext';

/**
 * BUG-008（NFR-001）：絞り込みの検査に要らない一覧（状態・プロジェクト）が、別の部品（絞り込みの欄・
 * コンテキストバー）で取り終えたときに、画面全体（かんばん 500 枚・ダッシュボードの全行）を描き直さない。
 * URL に条件があるときは、これまでどおり購読して取得を待つ。
 */
function setup(search: string, hook: 'task' | 'context') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const params = new URLSearchParams(search);
  const seen: { renders: number; ready: boolean } = { renders: 0, ready: false };
  function TaskProbe() {
    seen.renders++;
    seen.ready = useTaskFilters().ready;
    return null;
  }
  function ContextProbe() {
    seen.renders++;
    seen.ready = useContextFilters(params).ready;
    return null;
  }
  const Probe = hook === 'task' ? TaskProbe : ContextProbe;
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={client}>
      <ViewParamsContext.Provider value={{ params, setParams: () => undefined, view: 'kanban' }}>
        {children}
      </ViewParamsContext.Provider>
    </QueryClientProvider>
  );
  render(wrap(<Probe />));
  return { client, seen };
}

/** 一覧を入れ、通知（notifyManager は次の時点にまとめて知らせる）が届き終わるまで待つ */
async function settle(change: () => void): Promise<void> {
  await act(async () => {
    change();
    await new Promise((r) => setTimeout(r, 20));
  });
}

describe('絞り込みの一覧の購読（BUG-008）', () => {
  // 取得は終わらせない（一覧が届く時点は setQueryData で決める）
  beforeEach(() => vi.stubGlobal('fetch', () => new Promise<Response>(() => undefined)));
  afterEach(() => vi.unstubAllGlobals());

  it('useTaskFilters：URL に状態の条件が無ければ、設定（/settings）が届いても描き直さない', async () => {
    const { client, seen } = setup('', 'task');
    const before = seen.renders;
    expect(seen.ready).toBe(true);
    await settle(() => client.setQueryData(SETTINGS_KEY, SETTINGS));
    expect(seen.renders).toBe(before);
  });

  it('useTaskFilters：URL にプロジェクトの条件が無ければ、プロジェクトの一覧が届いても描き直さない', async () => {
    const { client, seen } = setup('', 'task');
    const before = seen.renders;
    await settle(() => client.setQueryData(projectsQuery.queryKey, projectsBody()));
    expect(seen.renders).toBe(before);
  });

  it('useTaskFilters：URL に状態の条件があれば、設定が届くまで待ち、届いたら ready になる', async () => {
    const { client, seen } = setup(`status=${S1}`, 'task');
    expect(seen.ready).toBe(false);
    await settle(() => client.setQueryData(SETTINGS_KEY, SETTINGS));
    expect(seen.ready).toBe(true);
  });

  it('useContextFilters：URL にプロジェクトの条件が無ければ、プロジェクトの一覧が届いても描き直さない', async () => {
    const { client, seen } = setup('', 'context');
    const before = seen.renders;
    expect(seen.ready).toBe(true);
    await settle(() => client.setQueryData(projectsQuery.queryKey, projectsBody()));
    expect(seen.renders).toBe(before);
  });

  it('useContextFilters：URL にプロジェクトの条件があれば、一覧が届くまで待ち、届いたら ready になる', async () => {
    const { client, seen } = setup(`project=${PID}`, 'context');
    expect(seen.ready).toBe(false);
    await settle(() => client.setQueryData(projectsQuery.queryKey, projectsBody()));
    expect(seen.ready).toBe(true);
  });
});
