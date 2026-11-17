import { afterEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse, makeSession, problemResponse } from '../test/helpers';
import {
  apiDownload,
  apiFetch,
  apiPath,
  fetchSession,
  fileNameFromDisposition,
  onUnauthenticated,
} from './client';
import { getCsrfToken, setCsrfToken } from './csrf';
import { getForcedLoginNotice, setForcedLoginNotice } from './loginNotice';
import { ApiError } from './problem';

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  onUnauthenticated(null);
});

function headersOf(call: unknown[] | undefined): Record<string, string> {
  const init = call?.[1] as RequestInit | undefined;
  return (init?.headers ?? {}) as Record<string, string>;
}

describe('apiFetch', () => {
  it('/api/v1 に Cookie つきで要求し、JSON を返す', async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => jsonResponse({ ok: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await apiFetch<{ ok: number }>('/tasks', { query: { page: 2, q: undefined } });
    expect(result).toEqual({ ok: 1 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/tasks?page=2');
    expect(init.credentials).toBe('same-origin');
    expect(headersOf(fetchMock.mock.calls[0])['X-CSRF-Token']).toBeUndefined();
  });

  it('変更系には CSRF トークンと JSON の Content-Type を付ける', async () => {
    setCsrfToken('tok-1');
    const fetchMock = vi.fn(async (..._args: unknown[]) => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await apiFetch('/auth/logout', { method: 'POST', body: { a: 1 } });
    expect(result).toBeUndefined();
    const headers = headersOf(fetchMock.mock.calls[0]);
    expect(headers['X-CSRF-Token']).toBe('tok-1');
    expect(headers['Content-Type']).toContain('application/json');
  });

  it('失敗は ApiError で投げる', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => problemResponse(404, 'NOT_FOUND')),
    );
    await expect(apiFetch('/tasks/x')).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('通信できないときは NETWORK_ERROR の ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    );
    const error = await apiFetch('/tasks').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetworkError).toBe(true);
  });

  it('403 CSRF_TOKEN_INVALID はトークンを取り直して1回だけ再送する', async () => {
    setCsrfToken('old');
    const session = { ...makeSession(), csrfToken: 'new' };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/auth/session')) return jsonResponse(session);
      const token = (init?.headers as Record<string, string>)['X-CSRF-Token'];
      return token === 'new'
        ? jsonResponse({ done: true })
        : problemResponse(403, 'CSRF_TOKEN_INVALID');
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiFetch('/tasks', { method: 'POST', body: {} })).resolves.toEqual({ done: true });
    expect(getCsrfToken()).toBe('new');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('CSRF の再送でも失敗したら、それ以上再送しない', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/auth/session')
        ? jsonResponse(makeSession())
        : problemResponse(403, 'CSRF_TOKEN_INVALID'),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiFetch('/tasks', { method: 'POST', body: {} })).rejects.toMatchObject({
      code: 'CSRF_TOKEN_INVALID',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('401 UNAUTHENTICATED で登録済みの処理を呼び、CSRF トークンを捨てる', async () => {
    setCsrfToken('tok');
    const handler = vi.fn();
    onUnauthenticated(handler);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => problemResponse(401, 'UNAUTHENTICATED')),
    );
    await expect(apiFetch('/tasks')).rejects.toMatchObject({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(getCsrfToken()).toBeNull();
  });

  it('LOGIN_FAILED（401）では処理を呼ばない', async () => {
    const handler = vi.fn();
    onUnauthenticated(handler);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => problemResponse(401, 'LOGIN_FAILED')),
    );
    await expect(apiFetch('/auth/login', { method: 'POST', body: {} })).rejects.toMatchObject({
      code: 'LOGIN_FAILED',
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(['ACCOUNT_LOCKED', 'INITIAL_PASSWORD_EXPIRED'])(
    'セッションのある要求で %s（401）：セッションの破棄の処理を呼び、案内を覚える（RV1-005）',
    async (code) => {
      setCsrfToken('tok');
      const handler = vi.fn();
      onUnauthenticated(handler);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => problemResponse(401, code)),
      );
      await expect(apiFetch('/auth/password', { method: 'POST', body: {} })).rejects.toMatchObject({
        code,
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(getCsrfToken()).toBeNull();
      expect(getForcedLoginNotice()).toBe(
        code === 'ACCOUNT_LOCKED' ? 'locked' : 'initialPasswordExpired',
      );
      setForcedLoginNotice(null);
    },
  );

  it('ログイン（/auth/login）の ACCOUNT_LOCKED は、処理を呼ばない（その場に文言を出す）', async () => {
    const handler = vi.fn();
    onUnauthenticated(handler);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => problemResponse(401, 'ACCOUNT_LOCKED')),
    );
    await expect(apiFetch('/auth/login', { method: 'POST', body: {} })).rejects.toMatchObject({
      code: 'ACCOUNT_LOCKED',
    });
    expect(handler).not.toHaveBeenCalled();
    expect(getForcedLoginNotice()).toBeNull();
  });

  it('セッションの取得に成功したら、覚えていた強制のログイン案内を捨てる（RV1-018）', async () => {
    // 他人の失敗でロックされ、セッションは消えていない場合：ACCOUNT_LOCKED を受けた後でも取得できる
    setCsrfToken('tok');
    onUnauthenticated(vi.fn());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => problemResponse(401, 'ACCOUNT_LOCKED')),
    );
    await expect(apiFetch('/auth/password', { method: 'POST', body: {} })).rejects.toBeDefined();
    expect(getForcedLoginNotice()).toBe('locked');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(makeSession())),
    );
    await fetchSession();
    expect(getForcedLoginNotice()).toBeNull();
  });

  it('セッションの取得に失敗（401）したときは、覚えていた案内を残す', async () => {
    setForcedLoginNotice('locked');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => problemResponse(401, 'UNAUTHENTICATED')),
    );
    await expect(fetchSession()).rejects.toMatchObject({ status: 401 });
    expect(getForcedLoginNotice()).toBe('locked');
    setForcedLoginNotice(null);
  });

  it('"/" で始まらないパスは拒否する', async () => {
    await expect(apiFetch('https://evil.example/x')).rejects.toThrow();
  });
});

describe('apiPath（パスの部品の符号化。SEC-073）', () => {
  it('埋め込む値を encodeURIComponent に通し、別の宛先にならないようにする', () => {
    expect(apiPath`/projects/${'abc'}/members`).toBe('/projects/abc/members');
    expect(apiPath`/projects/${'../users?x=1'}`).toBe('/projects/..%2Fusers%3Fx%3D1');
    expect(apiPath`/a/${1}/b/${'é'}`).toBe('/a/1/b/%C3%A9');
  });
  it('空・「.」・「..」は例外にする（SEC-079。パスの区切りや1つ上の階層に解釈されるため）', () => {
    expect(() => apiPath`/projects/${''}/members`).toThrow();
    expect(() => apiPath`/projects/${'.'}/members`).toThrow();
    expect(() => apiPath`/projects/${'..'}/members`).toThrow();
    expect(() => apiPath`/tasks/${'a'}/${'..'}`).toThrow();
    // 点を含むだけの値は通す
    expect(apiPath`/x/${'a.b'}/${'...'}`).toBe('/x/a.b/...');
  });
});

describe('apiDownload（CSV 出力。#58）', () => {
  it('Accept に text/csv を指定し、本文をファイルとして受け取る。名前は Content-Disposition から', async () => {
    const fetchMock = vi.fn(
      async (..._args: unknown[]) =>
        new Response('"a"\r\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="tasks-20261114-1530.csv"',
          },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const file = await apiDownload('/tasks/export', { query: { projectId: ['a', 'b'] } });
    expect(file.fileName).toBe('tasks-20261114-1530.csv');
    expect(await file.blob.text()).toBe('"a"\r\n');
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe('/api/v1/tasks/export?projectId=a&projectId=b');
    expect(headersOf(fetchMock.mock.calls[0])['Accept']).toContain('text/csv');
  });

  it('失敗の応答は apiFetch と同じ ApiError。CSV でない成功の応答も ApiError にする', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => problemResponse(404, 'NOT_FOUND')),
    );
    await expect(apiDownload('/tasks/export')).rejects.toMatchObject({ status: 404 });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }),
      ),
    );
    await expect(apiDownload('/tasks/export')).rejects.toBeInstanceOf(ApiError);
  });

  it('ファイル名は英数字・「.」「_」「-」だけを受け付ける（パス・制御文字・隠しファイルは使わない）', () => {
    expect(fileNameFromDisposition('attachment; filename="tasks-1.csv"')).toBe('tasks-1.csv');
    expect(fileNameFromDisposition('attachment; filename="../x.csv"')).toBeNull();
    expect(fileNameFromDisposition('attachment; filename="a b.csv"')).toBeNull();
    expect(fileNameFromDisposition('attachment; filename=".hidden"')).toBeNull();
    expect(fileNameFromDisposition('attachment')).toBeNull();
    expect(fileNameFromDisposition(null)).toBeNull();
  });
});
