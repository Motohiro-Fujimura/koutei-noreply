import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_QUERY_KEY, sessionQueryOptions } from '../api/session';
import { messages } from '../messages';
import { jsonResponse, makeSession, problemResponse, renderApp } from '../test/helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 1回目は成功、以降は next() の応答を返す fetch の代替 */
function stubSessionThen(next: () => Response) {
  let calls = 0;
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    if (!String(input).endsWith('/auth/session'))
      return Promise.resolve(problemResponse(404, 'NOT_FOUND'));
    calls += 1;
    return Promise.resolve(calls === 1 ? jsonResponse(makeSession('member')) : next());
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('RV0-005：読み込み済みのセッションの取り直しが失敗しても画面を消さない', () => {
  it.each([
    ['通信断', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['500', () => Promise.resolve(problemResponse(500, 'INTERNAL_ERROR'))],
    ['503', () => Promise.resolve(problemResponse(503, 'MAINTENANCE'))],
  ])('%s：子画面を残し、通知だけ出す', async (_name, failure) => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        calls += 1;
        return calls === 1 ? Promise.resolve(jsonResponse(makeSession('member'))) : failure();
      }),
    );
    const { client } = renderApp('/tasks');
    const heading = await screen.findByRole('heading', { level: 1, name: 'タスク一覧' });

    await act(async () => {
      await client.refetchQueries({ queryKey: SESSION_QUERY_KEY });
    });

    expect(await screen.findByText(messages.session.refreshFailed)).toBeInTheDocument();
    // 同じ要素が残っている（アンマウントされていない）
    expect(heading).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: messages.nav.label })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: messages.error.server.title }),
    ).not.toBeInTheDocument();
  });

  it('確定した 401 のときはログイン画面へ移す', async () => {
    stubSessionThen(() => problemResponse(401, 'UNAUTHENTICATED'));
    const { client, router } = renderApp('/tasks');
    await screen.findByRole('heading', { level: 1, name: 'タスク一覧' });

    await act(async () => {
      await client.refetchQueries({ queryKey: SESSION_QUERY_KEY });
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'ログイン' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('最初の読み込みが失敗したときは従来どおり SCR-E', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(problemResponse(500, 'INTERNAL_ERROR'))),
    );
    renderApp('/tasks');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.server.title }),
    ).toBeInTheDocument();
  });
});

describe('RV0-013：焦点が戻っただけではセッションを取り直さない', () => {
  it('セッションのクエリは焦点・回線の復帰で再取得しない設定', () => {
    expect(sessionQueryOptions.refetchOnWindowFocus).toBe(false);
    expect(sessionQueryOptions.refetchOnReconnect).toBe(false);
  });

  it('古くなっていても、焦点が戻って GET /auth/session を呼ばない', async () => {
    const fetchMock = stubSessionThen(() => jsonResponse(makeSession('member')));
    const { client } = renderApp('/tasks');
    await screen.findByRole('heading', { level: 1, name: 'タスク一覧' });
    // お知らせの帯（GET /notices/active）など、セッション以外の要求は数えない
    const sessionCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/session')).length;
    expect(sessionCalls()).toBe(1);

    // 鮮度を使い切った状態にして、タブの復帰を模擬する
    client.getQueryCache().find({ queryKey: SESSION_QUERY_KEY })?.setState({ dataUpdatedAt: 0 });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(sessionCalls()).toBe(1);
  });
});
