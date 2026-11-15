/**
 * ルートの結合試験（*.db.test.ts）で共通に使う小さな部品：API の呼び出し・エラーの検査・利用者の準備。
 * 土台は db-app.ts。
 */
import { expect } from 'vitest';
import type { UserRole } from '@app/shared';
import {
  call,
  createUser,
  login,
  loginAdmin,
  type LoggedIn,
  type Reply,
  type TestApp,
  type TestUser,
} from './db-app.js';

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** `/api/v1` 配下の API をセッションつきで呼ぶ。 */
export function api(
  t: TestApp,
  method: Method,
  path: string,
  l: LoggedIn | null,
  body?: unknown,
): Promise<Reply> {
  return call(t, {
    method,
    url: `/api/v1${path}`,
    ...(l === null ? {} : { sid: l.sid, csrf: l.csrf }),
    ...(body === undefined ? {} : { body }),
  });
}

/** RFC 9457 の応答（status・content-type・code）を確かめる。 */
export function expectProblem(r: Reply, status: number, code: string): void {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  expect(r.headers['content-type']).toContain('application/problem+json');
  expect(r.body.code).toBe(code);
}

export interface Actor {
  user: TestUser;
  l: LoggedIn;
}

/** 管理者（第二要素を登録済み・確認済み）。 */
export async function newAdmin(t: TestApp): Promise<Actor> {
  const user = await createUser(t, { role: 'admin', enrolled: true });
  return { user, l: await loginAdmin(t, user) };
}

/** 担当者・閲覧者（パスワードでログインした状態 ok）。 */
export async function newUser(t: TestApp, role: Exclude<UserRole, 'admin'>): Promise<Actor> {
  const user = await createUser(t, { role });
  return { user, l: await login(t, user) };
}

let seq = 0;
/** 一意な名前（プロジェクト名・区分名などは重複できないため、試験ごとにランダムな接尾辞をつける）。 */
export function uniqueName(prefix: string): string {
  seq += 1;
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}${seq}`;
}
