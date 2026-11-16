import { API_BASE } from '../config';
import type { Session } from '../shared';
import { noteServerActivity } from './activity';
import { getCsrfToken, setCsrfToken } from './csrf';
import { setForcedLoginNotice } from './loginNotice';
import { messages } from '../messages';
import { ApiError, networkError, parseErrorResponse } from './problem';

export type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON 本文（FormData のときは multipart として送る） */
  body?: unknown;
  query?: Record<string, QueryValue | readonly QueryValue[]>;
  signal?: AbortSignal | undefined;
}

const SAFE_METHODS = new Set(['GET', 'HEAD']);

let unauthenticatedHandler: (() => void) | null = null;

/** 401 UNAUTHENTICATED を受けたときに呼ぶ処理（セッションの破棄・ログイン画面へ）を登録する。 */
export function onUnauthenticated(handler: (() => void) | null): void {
  unauthenticatedHandler = handler;
}

/**
 * パスの組み立て用のタグ付きテンプレート（SEC-073）。埋め込む値は encodeURIComponent を通すので、
 * URL 由来の値にスラッシュ・疑問符・「..」があっても、別の API の宛先にならない。
 * 使い方：apiFetch(apiPath`/projects/${id}/members`)
 */
export function apiPath(
  strings: TemplateStringsArray,
  ...values: readonly (string | number)[]
): string {
  // 空・「.」・「..」は encodeURIComponent が変えず、パスの区切りや1つ上の階層に解釈される（SEC-079）
  for (const v of values) {
    const text = String(v);
    if (text === '' || text === '.' || text === '..') {
      throw new Error('API のパスに埋め込む値が不正です（空・「.」・「..」は使えません）');
    }
  }
  return strings.reduce(
    (acc, part, i) => acc + part + (i < values.length ? encodeURIComponent(String(values[i])) : ''),
    '',
  );
}

function buildUrl(
  path: string,
  query?: Record<string, QueryValue | readonly QueryValue[]>,
): string {
  if (!path.startsWith('/')) {
    throw new Error('API のパスは "/" で始めてください');
  }
  const url = `${API_BASE}${path}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    // 配列は同じ名前を繰り返す（projectId・statusId。API 4.5）
    for (const v of Array.isArray(value) ? value : [value]) {
      if (v !== undefined && v !== null) params.append(key, String(v));
    }
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json, application/problem+json' };
  let body: BodyInit | undefined;

  if (options.body instanceof FormData) {
    body = options.body; // Content-Type（境界つき）はブラウザに任せる
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    body = JSON.stringify(options.body);
  }

  if (!SAFE_METHODS.has(method)) {
    const csrf = getCsrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  try {
    return await fetch(buildUrl(path, options.query), {
      method,
      headers,
      body,
      // 同一オリジン配信（CORS は使わない）。Cookie（__Host-sid）を送る。
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal ?? null,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw networkError();
  }
}

async function readBody<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    // 成功の応答が JSON でない（中継装置の HTML など）。本文は使わず、共通のエラーに包む（RV0-023）
    throw new ApiError({
      status: res.status,
      code: 'UNKNOWN_ERROR',
      title: messages.error.server.title,
      requestId: res.headers.get('X-Request-Id') ?? undefined,
    });
  }
}

/** GET /auth/session を呼び、CSRF トークンを更新する。 */
export async function fetchSession(signal?: AbortSignal): Promise<Session> {
  const session = await apiFetch<Session>('/auth/session', { signal });
  setCsrfToken(session.csrfToken);
  // セッションが取れた＝サーバーはセッションを削除していない（他人の失敗でロックされた場合など）。
  // 覚えていた強制の案内を捨てる。残すと、後の無関係な 401 に「ロック」の案内が出る（RV1-018）
  setForcedLoginNotice(null);
  return session;
}

/** 制限状態の 403（設計 4.2）：セッションを取り直させ、入口の画面（SCR-02〜04）へ移す。 */
const RESTRICTED_CODES = new Set([
  'MFA_VERIFICATION_REQUIRED',
  'PASSWORD_CHANGE_REQUIRED',
  'MFA_ENROLLMENT_REQUIRED',
]);

function handleFailure(error: ApiError, path: string): ApiError {
  // セッション確認自体の 401 は画面の入口（SessionLayout）が扱う。ここで処理すると無限に再取得する。
  if (error.status === 401 && error.code === 'UNAUTHENTICATED' && path !== '/auth/session') {
    setCsrfToken(null);
    unauthenticatedHandler?.();
  } else if (
    error.status === 401 &&
    path !== '/auth/login' &&
    path !== '/auth/session' &&
    (error.code === 'ACCOUNT_LOCKED' || error.code === 'INITIAL_PASSWORD_EXPIRED')
  ) {
    // サーバーはセッションを削除している（API 4.1 #4〜#7・#64）。画面は文言を出し、ログイン画面へ移す（RV1-005）
    setCsrfToken(null);
    setForcedLoginNotice(error.code === 'ACCOUNT_LOCKED' ? 'locked' : 'initialPasswordExpired');
    unauthenticatedHandler?.();
  } else if (error.status === 403 && RESTRICTED_CODES.has(error.code)) {
    unauthenticatedHandler?.();
  }
  return error;
}

/**
 * `/api/v1` への fetch の薄い包み。
 * - 失敗は ApiError（RFC 9457 + code）として投げる。
 * - 変更系は X-CSRF-Token を付ける。403 CSRF_TOKEN_INVALID のときは、トークンを取り直して1回だけ再送する
 *   （サーバーは処理前に拒否するため、再送で二重実行にならない）。
 * - 401 UNAUTHENTICATED はログイン画面へ戻す処理（登録済みなら）を呼ぶ。
 */
export async function apiFetch<T = unknown>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const res = await send(path, options);
  if (res.ok) {
    noteServerActivity(path);
    return readBody<T>(res);
  }

  const error = await parseErrorResponse(res);
  const method = options.method ?? 'GET';

  if (error.code === 'CSRF_TOKEN_INVALID' && !SAFE_METHODS.has(method)) {
    try {
      await fetchSession(options.signal);
    } catch (sessionError) {
      // セッション切れ（401）なら、元の要求の失敗として未認証の処理を通す（RV0-020）
      throw sessionError instanceof ApiError ? handleFailure(sessionError, path) : sessionError;
    }
    const retry = await send(path, options);
    if (retry.ok) {
      noteServerActivity(path);
      return readBody<T>(retry);
    }
    throw handleFailure(await parseErrorResponse(retry), path);
  }
  throw handleFailure(error, path);
}
