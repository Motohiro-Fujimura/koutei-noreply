import type { FastifyInstance } from 'fastify';
import { allowedRoles, permissionOf, type PermissionId } from '@app/shared';
import type { RoutePolicy } from './guard.js';

/** policyFor で作った宣言（権限表から作ったことの印。SEC-072）。 */
const fromTable = new WeakSet<object>();

/**
 * 権限表（`@app/shared` の permissions.ts。API 2.8）から、ルートの宣言（config.policy）を作る。
 * ルートに権限を直接書かず、表の番号で参照する（表と実装がずれないように。全セルの試験も同じ表を使う）。
 * `○(M)` のメンバー判定（メンバーでなければ 404）はルートの中で行う（表は「範囲つきで許す」までを持つ）。
 */
export function policyFor(id: PermissionId, overrides: Partial<RoutePolicy> = {}): RoutePolicy {
  const policy: RoutePolicy =
    permissionOf(id).public === true
      ? { mode: 'public', ...overrides }
      : { mode: 'session', roles: allowedRoles(id), ...overrides };
  fromTable.add(policy);
  return policy;
}

/**
 * 権限表に移していない /api/v1 のルート（インクリメント1：認証・ユーザー管理。#1〜#7・#9〜#18・#64）。
 * 各ルートの宣言のままにしている（実装メモ B-36。表へ移す計画は 3章）。表に移したら、ここから消す。
 * 新しいルートをここに足してはならない（足すなら権限表に行を足し、policyFor で宣言する）。
 */
export const LEGACY_ROUTE_POLICIES: ReadonlySet<string> = new Set([
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/logout',
  'GET /api/v1/auth/session',
  'POST /api/v1/auth/password',
  'POST /api/v1/auth/mfa/verify',
  'POST /api/v1/auth/mfa/enroll',
  'POST /api/v1/auth/mfa/enroll/confirm',
  'POST /api/v1/auth/reauth',
  'GET /api/v1/users',
  'GET /api/v1/users/directory',
  'POST /api/v1/users',
  'GET /api/v1/users/:id',
  'PATCH /api/v1/users/:id',
  'POST /api/v1/users/:id/deactivate',
  'POST /api/v1/users/:id/activate',
  'POST /api/v1/users/:id/password-reset',
  'POST /api/v1/users/:id/mfa-reset',
  'POST /api/v1/users/:id/anonymize',
]);

/** `mode: 'session'` でロールを絞らないことが意図された API（全ロールが自分の範囲で使う。この3つだけ）。 */
export const SESSION_WITHOUT_ROLES_ALLOWED: ReadonlySet<string> = new Set([
  'GET /api/v1/auth/session',
  'POST /api/v1/auth/password',
  'GET /api/v1/users/directory',
]);

/**
 * ルートの宣言の検査（SEC-072）。問題があれば理由を返す：
 *  - 宣言がない
 *  - `mode: 'session'` なのに roles がない（許可一覧の3つを除く。閲覧者にも書き込みが開くのを防ぐ）
 *  - 権限表（policyFor）から作っておらず、許可一覧（LEGACY_ROUTE_POLICIES）にもない
 */
export function routePolicyProblem(
  method: string,
  url: string,
  policy: RoutePolicy | undefined,
): string | null {
  const key = `${method} ${url}`;
  if (policy === undefined) return `${key}：policy の宣言がありません`;
  if (policy.mode === 'session' && policy.roles === undefined) {
    if (!SESSION_WITHOUT_ROLES_ALLOWED.has(key)) {
      return `${key}：mode 'session' には roles が必要です（全ロールに開くことが意図なら許可一覧に足す）`;
    }
  }
  if (!fromTable.has(policy) && !LEGACY_ROUTE_POLICIES.has(key)) {
    return `${key}：権限表（policyFor）から作った宣言でも、許可一覧のルートでもありません`;
  }
  return null;
}

/** 起動中に宣言された /api/v1 のルート（試験が全件を確かめるための記録）。 */
const declared = new Map<string, { fromTable: boolean }>();

export function declaredV1Routes(): ReadonlyMap<string, { fromTable: boolean }> {
  return declared;
}

/**
 * /api/v1 の全ルートの宣言を、登録のときに検査する。違反があればアプリは起動しない（SEC-072）。
 * ルートを登録するより前に呼ぶ（onRoute は、その後に登録するルートにだけ効く）。
 */
export function enforceRoutePolicies(app: FastifyInstance): void {
  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/api/v1')) return;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      if (method === 'HEAD' || method === 'OPTIONS') continue; // GET に付く自動のルート
      const policy = route.config?.policy;
      const problem = routePolicyProblem(method, route.url, policy);
      if (problem !== null) throw new Error(`ルートの権限の宣言が不正です：${problem}`);
      declared.set(`${method} ${route.url}`, {
        fromTable: policy !== undefined && fromTable.has(policy),
      });
    }
  });
}
