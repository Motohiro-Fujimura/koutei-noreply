/**
 * 権限表（API 2.8。基本設計 6章）。API ごとに、管理者・担当者・閲覧者が実行できるかを1か所で持つ。
 * サーバーの認可（guard の `roles`）はこの表から作り（policyFor）、画面の出し分け・自動試験も同じ表を参照する
 * （NFR-010・REQ-005：権限表の全セル × 3権限の試験）。
 *
 *  - `allow`  ＝ ○（範囲の制限なし）
 *  - `member` ＝ ○(M)：メンバーのプロジェクトの範囲で実行できる（メンバーでなければ 404 NOT_FOUND）
 *  - `deny`   ＝ ×（403 FORBIDDEN。対象が存在するかにかかわらず同じ）
 *
 * 表には、権限表に移したインクリメント2以降の API だけを載せる（#8・#19〜#32・#44〜#56・#65・#66）。
 * インクリメント1の認証・ユーザー管理（#1〜#7・#9〜#18・#64）は、各ルートの宣言のまま（後続で表に移す。実装メモ B-36）。
 */
import type { UserRole } from './constants.js';

export type Access = 'allow' | 'member' | 'deny';

export interface PermissionEntry {
  /** API 一覧（API 3章）の番号。 */
  id: number;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** `/api/v1` を除いたパス（`{id}` は名前つきの位置）。 */
  path: string;
  /** 認証なしで呼べる（`GET /notices/active`）。ロールの列は参照用（全員 allow）。 */
  public?: true;
  admin: Access;
  member: Access;
  viewer: Access;
}

const ADMIN = { admin: 'allow', member: 'deny', viewer: 'deny' } as const;
/** 全員（状態が ok のログイン済み）。範囲は各 API が決める。 */
const ALL = { admin: 'allow', member: 'allow', viewer: 'allow' } as const;
/** 管理者は全プロジェクト、担当者・閲覧者はメンバーのプロジェクトだけ（○(M)）。 */
const SCOPED = { admin: 'allow', member: 'member', viewer: 'member' } as const;

export const PERMISSIONS = [
  { id: 8, method: 'GET', path: '/notices/active', public: true, ...ALL },
  { id: 19, method: 'GET', path: '/projects', ...SCOPED },
  { id: 20, method: 'POST', path: '/projects', ...ADMIN },
  { id: 21, method: 'GET', path: '/projects/{id}', ...SCOPED },
  { id: 22, method: 'PATCH', path: '/projects/{id}', ...ADMIN },
  { id: 23, method: 'POST', path: '/projects/{id}/archive', ...ADMIN },
  { id: 24, method: 'POST', path: '/projects/{id}/restore', ...ADMIN },
  { id: 25, method: 'GET', path: '/projects/{id}/members', ...SCOPED },
  { id: 26, method: 'POST', path: '/projects/{id}/members', ...ADMIN },
  { id: 27, method: 'DELETE', path: '/projects/{id}/members/{userId}', ...ADMIN },
  { id: 28, method: 'GET', path: '/projects/{id}/processes', ...SCOPED },
  { id: 29, method: 'POST', path: '/projects/{id}/processes', ...ADMIN },
  { id: 30, method: 'PUT', path: '/projects/{id}/processes/order', ...ADMIN },
  { id: 31, method: 'PATCH', path: '/processes/{id}', ...ADMIN },
  { id: 32, method: 'DELETE', path: '/processes/{id}', ...ADMIN },
  { id: 44, method: 'GET', path: '/settings', ...ALL },
  { id: 45, method: 'POST', path: '/settings/statuses', ...ADMIN },
  { id: 46, method: 'PATCH', path: '/settings/statuses/{id}', ...ADMIN },
  { id: 47, method: 'PUT', path: '/settings/statuses/order', ...ADMIN },
  { id: 48, method: 'DELETE', path: '/settings/statuses/{id}', ...ADMIN },
  { id: 49, method: 'POST', path: '/settings/categories', ...ADMIN },
  { id: 50, method: 'PATCH', path: '/settings/categories/{id}', ...ADMIN },
  { id: 51, method: 'PUT', path: '/settings/categories/order', ...ADMIN },
  { id: 52, method: 'DELETE', path: '/settings/categories/{id}', ...ADMIN },
  { id: 53, method: 'PATCH', path: '/settings/due-soon-days', ...ADMIN },
  { id: 54, method: 'GET', path: '/notices', ...ADMIN },
  { id: 55, method: 'POST', path: '/notices', ...ADMIN },
  { id: 56, method: 'PATCH', path: '/notices/{id}', ...ADMIN },
  // 設定の一括保存（RV2-002。SCR-15 の［変更を保存］。個別の #45〜#52 も残す）
  { id: 65, method: 'PUT', path: '/settings/statuses', ...ADMIN },
  { id: 66, method: 'PUT', path: '/settings/categories', ...ADMIN },
] as const satisfies readonly PermissionEntry[];

export type PermissionId = (typeof PERMISSIONS)[number]['id'];

export function permissionOf(id: PermissionId): PermissionEntry {
  const entry = PERMISSIONS.find((p) => p.id === id);
  if (entry === undefined) throw new Error(`権限表にない API です：#${id}`);
  return entry;
}

/** その API を（範囲つきを含めて）実行できるロール。ガードの `roles` に使う。 */
export function allowedRoles(id: PermissionId): UserRole[] {
  const e = permissionOf(id);
  const roles: UserRole[] = [];
  if (e.admin !== 'deny') roles.push('admin');
  if (e.member !== 'deny') roles.push('member');
  if (e.viewer !== 'deny') roles.push('viewer');
  return roles;
}

/** そのロールの権限（画面の出し分け・試験用）。 */
export function accessOf(id: PermissionId, role: UserRole): Access {
  return permissionOf(id)[role];
}
