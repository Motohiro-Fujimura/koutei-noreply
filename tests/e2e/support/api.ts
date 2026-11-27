/**
 * 画面の API（/api/v1）を、ログイン済みのブラウザの Cookie で直接呼ぶ補助。
 * 試験の「準備」（プロジェクト・タスクの作成）にだけ使う。試験の対象の操作は画面で行う。
 * 変更系は Origin と X-CSRF-Token（GET /auth/session の csrfToken）を付ける。
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { WEB_ORIGIN } from './env.js';

export interface ApiResult<T = unknown> {
  status: number;
  body: T;
  /** Retry-After ヘッダー（秒）。なければ undefined。 */
  retryAfterSeconds?: number;
}

export class Api {
  private csrf: string | null = null;
  constructor(private readonly request: APIRequestContext) {}

  private async token(): Promise<string> {
    if (this.csrf === null) {
      const res = await this.request.get('/api/v1/auth/session');
      const json = (await res.json()) as { csrfToken?: string };
      if (json.csrfToken === undefined) throw new Error('CSRF トークンを取得できません');
      this.csrf = json.csrfToken;
    }
    return this.csrf;
  }

  async call<T = Record<string, unknown>>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { Origin: WEB_ORIGIN };
    if (method !== 'GET') headers['X-CSRF-Token'] = await this.token();
    const res = await this.request.fetch(`/api/v1${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { data: body }),
    });
    const text = await res.text();
    const ra = Number(res.headers()['retry-after']);
    return {
      status: res.status(),
      body: (text ? JSON.parse(text) : null) as T,
      ...(Number.isFinite(ra) ? { retryAfterSeconds: ra } : {}),
    };
  }

  /** 成功（2xx）を前提に呼ぶ。 */
  async ok<T = Record<string, unknown>>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const r = await this.call<T>(method, path, body);
    if (r.status < 200 || r.status >= 300) {
      throw new Error(`${method} ${path} が ${r.status}：${JSON.stringify(r.body)}`);
    }
    return r.body;
  }
}

/** ログイン済みの page の Cookie を使う API。 */
export function apiOf(page: Page): Api {
  return new Api(page.context().request);
}
