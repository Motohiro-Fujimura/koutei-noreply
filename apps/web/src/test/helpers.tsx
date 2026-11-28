import { createTheme, MantineThemeProvider } from '@mantine/core';
import { render } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { RouterProvider, type InitialEntry } from 'react-router';
import { vi } from 'vitest';
import { setCsrfToken } from '../api/csrf';
import { createQueryClient } from '../api/queryClient';
import { AppProviders } from '../providers';
import { createTestRouter } from '../routes';
import type { Role, Session, SessionState } from '../shared';

export function makeSession(role: Role = 'member', state: SessionState = 'ok'): Session {
  return {
    user: { id: 'u1', loginId: 'taro', displayName: '山田（営業）', role },
    state,
    csrfToken: 'csrf-token-1',
    idleTimeoutSeconds: 3600,
    idleExpiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    absoluteExpiresAt: new Date(Date.now() + 12 * 60 * 60_000).toISOString(),
    cursor: 1,
  };
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

export function problemResponse(
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({
      type: `/problems/${code.toLowerCase()}`,
      title: `題名 ${code}`,
      status,
      code,
      ...extra,
    }),
    { status, headers: { 'Content-Type': 'application/problem+json; charset=utf-8', ...headers } },
  );
}

/** matchMedia を差し替えてスマートフォン幅にする。 */
export function setPhone(isPhone: boolean): void {
  window.matchMedia = (query: string) =>
    ({
      matches: isPhone && query.includes('max-width'),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

/** GET /auth/session に session（または失敗応答）を返す fetch の代替を入れる。 */
export function stubSession(result: Session | (() => Response)): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/auth/session')) {
      return typeof result === 'function' ? result() : jsonResponse(result);
    }
    return problemResponse(404, 'NOT_FOUND');
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/**
 * `portals: true` のときの追加の theme。env が 'test' でなくなると Popover の hideDetached が効き、
 * jsdom は要素の大きさがすべて 0 のため、メニューに display: none が付いてしまう（RVF-031。
 * @mantine/core の Popover.mjs の referenceHidden）。試験では無効にする。
 */
const portalsTestTheme = createTheme({
  components: { Popover: { defaultProps: { hideDetached: false } } },
});

/**
 * 画面を描く。既定は Mantine の試験用の動き（遷移なし・ポータルなし＝ダイアログは描いた場所に入る）。
 * `portals: true` で本番と同じく共有のポータル（body の末尾）に入れる。ダイアログの重なり順
 * （DOM の順で前面が決まる。BUG-009）を確かめる試験で使う。
 */
export function renderApp(path: InitialEntry, options: { portals?: boolean } = {}) {
  setCsrfToken(null);
  const router = createTestRouter([path]);
  const client = createQueryClient();
  const utils = render(
    <AppProviders client={client} testEnv={!options.portals}>
      {options.portals ? (
        <MantineThemeProvider theme={portalsTestTheme}>
          <RouterProvider router={router} />
        </MantineThemeProvider>
      ) : (
        <RouterProvider router={router} />
      )}
    </AppProviders>,
  );
  return { router, client, ...utils };
}

export interface RecordedRequest {
  method: string;
  path: string;
  /** クエリ文字列（繰り返しの名前は getAll で取る） */
  query: URLSearchParams;
  body: unknown;
  headers: Headers;
}

export type ApiHandler = (req: RecordedRequest) => Response | object | Promise<Response | object>;

/**
 * 「METHOD /パス」ごとの応答を返す fetch の代替を入れる（`/api/v1` は除いて照合）。
 * - 値が関数なら呼ぶ。Response はそのまま、それ以外のオブジェクトは 200 の JSON にする。
 * - 未登録：GET /auth/session は 401（未ログイン）、それ以外は 404。
 * 戻り値の `requests` に、受けた要求（本文は JSON として読んだもの）が順に残る。
 */
export function stubApi(routes: Record<string, ApiHandler>) {
  const requests: RecordedRequest[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: unknown;
    if (typeof init?.body === 'string') body = JSON.parse(init.body);
    const req: RecordedRequest = {
      method,
      path,
      query: url.searchParams,
      body,
      headers: new Headers(init?.headers),
    };
    requests.push(req);
    const handler = routes[`${method} ${path}`];
    if (!handler) {
      if (method === 'GET' && path === '/auth/session')
        return problemResponse(401, 'UNAUTHENTICATED');
      return problemResponse(404, 'NOT_FOUND');
    }
    const out = await handler(req);
    return out instanceof Response ? out : jsonResponse(out);
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    requests,
    /** 指定の要求だけを取り出す */
    calls: (method: string, path: string) =>
      requests.filter((r) => r.method === method && r.path === path),
  };
}

/** 入力欄に値を入れる（1文字ずつ打たず、貼り付けで入れる。jsdom は Mantine の再描画が遅いため） */
export async function enter(user: UserEvent, element: HTMLElement, text: string): Promise<void> {
  await user.click(element);
  await user.paste(text);
}
