import type { FastifyInstance } from 'fastify';
import { allowedRoles, permissionOf, type PermissionId } from '@app/shared';
import type { RoutePolicy } from './guard.js';

/** policyFor で作った宣言（権限表から作ったことの印。SEC-072）。 */
const fromTable = new WeakSet<object>();

/**
 * 権限表（`@app/shared` の permissions.ts。API 2.8）から、ルートの宣言（config.policy）を作る。
 * ルートに権限・状態を直接書かず、表の番号で参照する（表と実装がずれないように。全セルの試験も同じ表を使う）。
 * 表が持つのは mode（公開・任意のセッション・セッション必須）・roles・states・reauth（`true` のものだけ。
 * `'conditional'` はハンドラが判定する）・activity。
 * `○(M)` のメンバー判定（メンバーでなければ 404）はルートの中で行う（表は「範囲つきで許す」までを持つ）。
 *
 * 上書きの引数は持たない（SEC-077・086、RV3-009）：表より緩い宣言を作る経路を残さない。返す値と配列は
 * `Object.freeze` する（作った後に roles を足されても、登録の検査を通ってしまうのを防ぐ）。表の配列は
 * 共有なので、コピーしてから固める。
 */
export function policyFor(id: PermissionId): RoutePolicy {
  const e = permissionOf(id);
  const policy: RoutePolicy =
    e.public === true
      ? { mode: 'public' }
      : {
          mode: e.optionalSession === true ? 'optional' : 'session',
          roles: Object.freeze([...allowedRoles(id)]),
          ...(e.states === undefined ? {} : { states: Object.freeze([...e.states]) }),
          ...(e.reauth === true ? { reauth: true } : {}),
          ...(e.activity === undefined ? {} : { activity: e.activity }),
        };
  const result: RoutePolicy = Object.freeze(policy);
  fromTable.add(result);
  return result;
}

/**
 * 権限表に移していない /api/v1 のルートの許可一覧。インクリメント3で全ルートを表に移したため空
 * （RV2-005(c)・B-58）。新しいルートをここに足してはならない（足すなら権限表に行を足し、policyFor で宣言する）。
 */
export const LEGACY_ROUTE_POLICIES: ReadonlySet<string> = new Set<string>();

/**
 * ルートの宣言の検査（SEC-072）。問題があれば理由を返す：
 *  - 宣言がない
 *  - `mode: 'session'` なのに roles がない（閲覧者にも書き込みが開くのを防ぐ。表から作れば必ず roles が付く）
 *  - 権限表（policyFor）から作っておらず、許可一覧（LEGACY_ROUTE_POLICIES。空）にもない
 *  - `Object.isFrozen` でない（宣言とその配列は固める。SEC-086）
 */
export function routePolicyProblem(
  method: string,
  url: string,
  policy: RoutePolicy | undefined,
): string | null {
  const key = `${method} ${url}`;
  if (policy === undefined) return `${key}：policy の宣言がありません`;
  if (policy.mode === 'session' && policy.roles === undefined) {
    return `${key}：mode 'session' には roles が必要です`;
  }
  if (!fromTable.has(policy) && !LEGACY_ROUTE_POLICIES.has(key)) {
    return `${key}：権限表（policyFor）から作った宣言でも、許可一覧のルートでもありません`;
  }
  // 作った後に書き換えられた宣言を通さない（SEC-086）。
  if (!(
    Object.isFrozen(policy) &&
    (policy.roles === undefined || Object.isFrozen(policy.roles)) &&
    (policy.states === undefined || Object.isFrozen(policy.states))
  )) {
    return `${key}：宣言が固められていません（policyFor の返す値は変更できません）`;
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
