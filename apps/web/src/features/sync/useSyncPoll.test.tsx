import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSyncIdleExpiresAt, resetActivity } from '../../api/activity';
import { setCsrfToken } from '../../api/csrf';
import { ACTIVE_NOTICES_KEY } from '../../components/NoticeBanner';
import { jsonResponse, problemResponse } from '../../test/helpers';
import { getSyncStatus, resetSyncStatus } from './syncStore';
import {
  retryAfterToMs,
  useSyncPoll,
  type UseSyncPollOptions,
  type ViewChanges,
} from './useSyncPoll';

function syncBody(over: Record<string, unknown> = {}, changes: Record<string, unknown> = {}) {
  return {
    cursor: 11,
    reset: false,
    today: '2026-11-14',
    buildId: 'b1',
    sessionIdleExpiresAt: '2026-11-14T11:32:15+09:00',
    changes: {
      tasks: { changed: [], deleted: [], overflow: false },
      processes: { changed: [], deleted: [] },
      projects: { changed: [] },
      members: { changedProjectIds: [], mine: false },
      global: [],
      ...changes,
    },
    ...over,
  };
}

type Handler = (url: URL) => Response | Promise<Response>;

function setup(handler: Handler, opts: Partial<UseSyncPollOptions> = {}) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      urls.push(url);
      return handler(url);
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const reflect = vi.fn<(c: ViewChanges) => Promise<void>>(async () => undefined);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    (p: Partial<UseSyncPollOptions>) => useSyncPoll({ cursor: 10, reflect, ...opts, ...p }),
    { wrapper, initialProps: {} },
  );
  return { urls, client, reflect, ...hook };
}

const syncCalls = (urls: URL[]) => urls.filter((u) => u.pathname === '/api/v1/sync');
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  setCsrfToken(null);
  resetActivity();
  resetSyncStatus();
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
});

describe('GET /sync のポーリング（ADR-005・設計 5.3）', () => {
  it('20秒ごとに since（ビューの cursor）と projectId を付けて呼び、応答の cursor を次の since にする', async () => {
    const { urls } = setup(() => jsonResponse(syncBody({ cursor: 12 })), {
      projectIds: ['p1', 'p2'],
    });
    await tick(19_000);
    expect(syncCalls(urls)).toHaveLength(0);
    await tick(1_500);
    expect(syncCalls(urls)).toHaveLength(1);
    const first = syncCalls(urls)[0];
    expect(first?.searchParams.get('since')).toBe('10');
    expect(first?.searchParams.getAll('projectId')).toEqual(['p1', 'p2']);
    await tick(20_000);
    expect(syncCalls(urls)[1]?.searchParams.get('since')).toBe('12');
  });

  it('ビューの cursor は最初の1回だけ使い、以後の since は変更確認の応答の cursor だけで進める（RV4-002）', async () => {
    const { urls, rerender } = setup(() => jsonResponse(syncBody({ cursor: 12 })));
    // ビューが自分の書き込みなどで取り直され、cursor が進んだ（途中の設定・お知らせ・メンバーの変更は、ビューからは分からない）
    rerender({ cursor: 50 });
    await tick(20_500);
    expect(syncCalls(urls)[0]?.searchParams.get('since')).toBe('10');
    rerender({ cursor: 99 });
    await tick(20_000);
    expect(syncCalls(urls)[1]?.searchParams.get('since')).toBe('12');
  });

  it('ビューの cursor が取れるまで（undefined）・停止中（enabled=false）は呼ばない', async () => {
    const a = setup(() => jsonResponse(syncBody()), { cursor: undefined });
    await tick(60_000);
    expect(syncCalls(a.urls)).toHaveLength(0);
    const b = setup(() => jsonResponse(syncBody()), { enabled: false });
    await tick(60_000);
    expect(syncCalls(b.urls)).toHaveLength(0);
  });

  it('sessionIdleExpiresAt でログイン期限の時刻を更新し、「最新」の時刻を記録する', async () => {
    setup(() => jsonResponse(syncBody()));
    expect(getSyncIdleExpiresAt()).toBeNull();
    await tick(20_500);
    expect(getSyncIdleExpiresAt()).toBe(new Date('2026-11-14T11:32:15+09:00').getTime());
    expect(getSyncStatus().lastOkAt).not.toBeNull();
    expect(getSyncStatus().failures).toBe(0);
  });

  it('ビューに関わる変更があったときだけ reflect を呼ぶ（変わったタスクと削除の ID つき）', async () => {
    let n = 0;
    const { reflect } = setup(() =>
      jsonResponse(
        n++ === 0
          ? syncBody()
          : syncBody({}, { tasks: { changed: ['t1'], deleted: ['t9'], overflow: false } }),
      ),
    );
    await tick(20_500);
    expect(reflect).not.toHaveBeenCalled();
    await tick(20_000);
    expect(reflect).toHaveBeenCalledTimes(1);
    expect(reflect.mock.calls[0]?.[0]).toEqual({
      taskIds: ['t1'],
      deletedTaskIds: ['t9'],
      wholesale: false,
    });
  });

  it('変更が多すぎる（overflow）ときは wholesale（ID で追わず全部取り直す）', async () => {
    const { reflect } = setup(() =>
      jsonResponse(syncBody({}, { tasks: { changed: [], deleted: [], overflow: true } })),
    );
    await tick(20_500);
    expect(reflect.mock.calls[0]?.[0].wholesale).toBe(true);
  });

  it('失敗は1回で間隔を60秒に延ばし、2回連続で帯の状態になる。成功で戻り、復帰を知らせる', async () => {
    let n = 0;
    const { urls } = setup(() =>
      n++ < 2 ? problemResponse(500, 'INTERNAL_ERROR') : jsonResponse(syncBody()),
    );
    await tick(20_500); // 1回目：失敗
    expect(syncCalls(urls)).toHaveLength(1);
    expect(getSyncStatus().failures).toBe(1);
    await tick(30_000); // 20秒では次を呼ばない（60秒に延びた）
    expect(syncCalls(urls)).toHaveLength(1);
    await tick(30_000); // 2回目：失敗（連続2回）
    expect(syncCalls(urls)).toHaveLength(2);
    expect(getSyncStatus().failures).toBe(2);
    await tick(60_500); // 3回目：成功
    expect(syncCalls(urls)).toHaveLength(3);
    expect(getSyncStatus().failures).toBe(0);
    expect(getSyncStatus().recovered).toBe(true);
    // 成功のあとは20秒に戻る
    await tick(20_500);
    expect(syncCalls(urls)).toHaveLength(4);
  });

  it('429（回数制限）で Retry-After が60秒より長ければ、その秒数だけ待ってから次を呼ぶ', async () => {
    let n = 0;
    const { urls } = setup(() =>
      n++ < 1
        ? problemResponse(429, 'RATE_LIMITED', {}, { 'Retry-After': '150' })
        : jsonResponse(syncBody()),
    );
    await tick(20_500); // 1回目：429
    expect(syncCalls(urls)).toHaveLength(1);
    await tick(100_000); // 失敗から60秒を過ぎても、150秒たつまでは呼ばない
    expect(syncCalls(urls)).toHaveLength(1);
    await tick(60_000); // 失敗から150秒を過ぎた
    expect(syncCalls(urls)).toHaveLength(2);
    expect(getSyncStatus().failures).toBe(0);
  });

  it('429 でも Retry-After がなければ、ふつうの失敗と同じ（60秒）', async () => {
    let n = 0;
    const { urls } = setup(() =>
      n++ < 1 ? problemResponse(429, 'RATE_LIMITED') : jsonResponse(syncBody()),
    );
    await tick(20_500);
    await tick(60_000);
    expect(syncCalls(urls)).toHaveLength(2);
  });

  it('retryAfterToMs：不正な値は0、長すぎる値は5分で打ち切る', () => {
    expect(retryAfterToMs(undefined)).toBe(0);
    expect(retryAfterToMs(0)).toBe(0);
    expect(retryAfterToMs(Number.NaN)).toBe(0);
    expect(retryAfterToMs(90)).toBe(90_000);
    expect(retryAfterToMs(86_400)).toBe(300_000);
  });

  it('401 は失敗として数えない（ログイン画面へ移る処理に任せる）', async () => {
    setup(() => problemResponse(401, 'UNAUTHENTICATED'));
    await tick(20_500);
    expect(getSyncStatus().failures).toBe(0);
  });

  it('裏のタブでは呼ばず、表に戻ったらすぐ1回呼ぶ', async () => {
    const { urls } = setup(() => jsonResponse(syncBody()));
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await tick(60_000);
    expect(syncCalls(urls)).toHaveLength(0);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(syncCalls(urls)).toHaveLength(1);
  });

  it('ドラッグ中（hold）は反映を保留し、終わったあとにまとめて反映する（設計 7.7.5）', async () => {
    let n = 0;
    const bodies = [
      syncBody({ cursor: 11 }, { tasks: { changed: ['a'], deleted: [], overflow: false } }),
      syncBody({ cursor: 12 }, { tasks: { changed: ['b'], deleted: [], overflow: false } }),
    ];
    const { reflect, rerender } = setup(() => jsonResponse(bodies[n++] ?? syncBody()), {
      hold: true,
    });
    await tick(20_500);
    await tick(20_000);
    expect(reflect).not.toHaveBeenCalled();
    rerender({ hold: false });
    await tick(10);
    expect(reflect).toHaveBeenCalledTimes(1);
    expect(reflect.mock.calls[0]?.[0].taskIds.sort()).toEqual(['a', 'b']);
  });

  it('お知らせの変更（global.notices）で、お知らせのキャッシュを取り直す（SEC-070 ④）', async () => {
    const { client } = setup(() => jsonResponse(syncBody({}, { global: ['notices'] })));
    client.setQueryData(ACTIVE_NOTICES_KEY, { items: [] });
    await tick(20_500);
    expect(client.getQueryState(ACTIVE_NOTICES_KEY)?.isInvalidated).toBe(true);
  });

  it('画面と違うビルドの ID を受けたら、再読み込みの案内を出す状態にする', async () => {
    let n = 0;
    setup(() => jsonResponse(syncBody({ buildId: n++ === 0 ? 'b1' : 'b2' })));
    await tick(20_500);
    expect(getSyncStatus().newBuild).toBe(false);
    await tick(20_000);
    expect(getSyncStatus().newBuild).toBe(true);
  });

  it('ビルド ID が埋め込まれているときは、最初の応答から比べる（違えば案内を出す）', async () => {
    vi.stubGlobal('__BUILD_ID__', 'b1');
    try {
      setup(() => jsonResponse(syncBody({ buildId: 'b2' })));
      await tick(20_500);
      expect(getSyncStatus().newBuild).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ビルド ID が埋め込まれていて、応答が同じなら案内を出さない', async () => {
    vi.stubGlobal('__BUILD_ID__', 'b1');
    try {
      setup(() => jsonResponse(syncBody({ buildId: 'b1' })));
      await tick(20_500);
      await tick(20_000);
      expect(getSyncStatus().newBuild).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('埋め込みが dev のときは、最初に見た buildId を基準にする（最初が何でも案内なし）', async () => {
    vi.stubGlobal('__BUILD_ID__', 'dev');
    try {
      setup(() => jsonResponse(syncBody({ buildId: 'x1' })));
      await tick(20_500);
      await tick(20_000);
      expect(getSyncStatus().newBuild).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('画面を離れたら止まり、取得中の表示を消す', async () => {
    const { urls, unmount } = setup(() => jsonResponse(syncBody()));
    await tick(20_500);
    unmount();
    expect(getSyncStatus().active).toBe(false);
    await tick(60_000);
    expect(syncCalls(urls)).toHaveLength(1);
  });
});
