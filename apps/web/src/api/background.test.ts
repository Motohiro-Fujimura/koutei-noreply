import {
  focusManager,
  InfiniteQueryObserver,
  onlineManager,
  QueryClient,
  QueryObserver,
} from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reflectViews } from '../features/sync/applySync';
import { jsonResponse } from '../test/helpers';
import { getLastActivityAt, resetActivity } from './activity';
import { apiFetch, BACKGROUND_HEADER, isInBackground, runInBackground } from './client';
import { createQueryClient } from './queryClient';

/** RV4-001：背景の取り直し（変更確認・焦点・再接続・お知らせの定期）は、操作に数えない */
function stubFetch() {
  const calls: { path: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        path: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return jsonResponse({ ok: 1 });
    }),
  );
  return calls;
}

beforeEach(() => resetActivity());
afterEach(() => vi.unstubAllGlobals());

describe('背景の要求（X-Background-Refresh。RV4-001）', () => {
  it('通常の GET には印を付けず、最後の操作の時刻を進める', async () => {
    const calls = stubFetch();
    await apiFetch('/tasks');
    expect(calls[0]?.headers[BACKGROUND_HEADER]).toBeUndefined();
    expect(getLastActivityAt()).not.toBeNull();
  });

  it('background: true の GET には印を付け、時刻を進めない', async () => {
    const calls = stubFetch();
    await apiFetch('/notices/active', { background: true });
    expect(calls[0]?.headers[BACKGROUND_HEADER]).toBe('1');
    expect(getLastActivityAt()).toBeNull();
  });

  it('runInBackground の中で始めた GET に印を付ける。外では付けない', async () => {
    const calls = stubFetch();
    await Promise.all([runInBackground(() => apiFetch('/a')), apiFetch('/b')]);
    expect(calls.find((c) => c.path.endsWith('/a'))?.headers[BACKGROUND_HEADER]).toBe('1');
    expect(calls.find((c) => c.path.endsWith('/b'))?.headers[BACKGROUND_HEADER]).toBeUndefined();
  });

  it('変更系（POST など）には付けない（書き込みは常に操作）', async () => {
    const calls = stubFetch();
    await runInBackground(() => apiFetch('/tasks', { method: 'POST', body: {} }));
    expect(calls[0]?.headers[BACKGROUND_HEADER]).toBeUndefined();
    expect(getLastActivityAt()).not.toBeNull();
  });

  it('変更確認の結果で取り直すビュー（reflectViews）の要求に印が付き、操作の時刻は進まない', async () => {
    const calls = stubFetch();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver(client, {
      queryKey: ['tasks', 'list', 'x'],
      queryFn: ({ signal }) => apiFetch('/tasks', { signal }),
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    // 最初の表示は利用者の操作（数える）
    expect(calls[0]?.headers[BACKGROUND_HEADER]).toBeUndefined();
    await vi.waitFor(() => expect(getLastActivityAt()).not.toBeNull());
    resetActivity();

    await reflectViews(client);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers[BACKGROUND_HEADER]).toBe('1');
    expect(getLastActivityAt()).toBeNull();
    unsubscribe();
  });

  it('無限の取得の2ページ目以降にも印が付き、時刻は進まない（RV4-020）', async () => {
    const calls = stubFetch();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new InfiniteQueryObserver(client, {
      queryKey: ['tasks', 'list', 'inf'],
      initialPageParam: 0,
      queryFn: ({ pageParam, signal }) =>
        apiFetch('/tasks', { query: { offset: pageParam }, signal }),
      getNextPageParam: (_l, all) => (all.length < 2 ? all.length : undefined),
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBeDefined());
    await observer.fetchNextPage();
    expect(calls).toHaveLength(2);
    resetActivity();
    await reflectViews(client);
    // 2ページとも取り直される
    expect(calls).toHaveLength(4);
    expect(calls.slice(2).map((c) => c.headers[BACKGROUND_HEADER])).toEqual(['1', '1']);
    expect(getLastActivityAt()).toBeNull();
    unsubscribe();
  });

  it('背景の取り直しの再試行にも印が付く（RV4-020）', async () => {
    const headers: (string | undefined)[] = [];
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
        headers.push((init?.headers as Record<string, string>)[BACKGROUND_HEADER]);
        return n++ === 0 ? new Response('x', { status: 500 }) : jsonResponse({ ok: 1 });
      }),
    );
    const client = new QueryClient();
    await runInBackground(() =>
      client.fetchQuery({
        queryKey: ['retry'],
        queryFn: ({ signal }) => apiFetch('/tasks', { signal }),
        retry: 1,
        retryDelay: 5,
      }),
    );
    expect(headers).toEqual(['1', '1']);
    expect(getLastActivityAt()).toBeNull();
  });

  it('焦点が戻った・再接続したときの通知は、背景の中で配られる（そこで始まる取り直しに印が付く）', () => {
    createQueryClient(); // 受け取りを包む
    const seen: string[] = [];
    const offFocus = focusManager.subscribe(() => seen.push('focus:' + String(isInBackground())));
    const offOnline = onlineManager.subscribe(() =>
      seen.push('online:' + String(isInBackground())),
    );
    const visibility = (state: 'hidden' | 'visible') =>
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    visibility('hidden');
    window.dispatchEvent(new Event('visibilitychange'));
    visibility('visible');
    window.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    expect(seen).toContain('focus:true');
    expect(seen.filter((x) => x.startsWith('focus')).every((x) => x === 'focus:true')).toBe(true);
    expect(seen).toContain('online:true');
    expect(isInBackground()).toBe(false); // 外では印を立てたままにしない
    offFocus();
    offOnline();
  });
});
