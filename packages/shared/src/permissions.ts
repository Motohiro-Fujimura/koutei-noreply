/**
 * 権限表（API 2.8。基本設計 6章）。API ごとに、管理者・担当者・閲覧者が実行できるかを1か所で持つ。
 * サーバーの認可（guard の `roles`）はこの表から作り（policyFor）、画面の出し分け・自動試験も同じ表を参照する
 * （NFR-010・REQ-005：権限表の全セル × 3権限の試験）。
 *
 *  - `allow`  ＝ ○（範囲の制限なし）
 *  - `member` ＝ ○(M)：メンバーのプロジェクトの範囲で実行できる（メンバーでなければ 404 NOT_FOUND）
 *  - `deny`   ＝ ×（403 FORBIDDEN。対象が存在するかにかかわらず同じ）
 *
 * 表には、サーバーの全 API を載せる（インクリメント3で、インクリメント1の認証・ユーザー管理 #1〜#7・#9〜#18・#64 も
 * 移した。RV2-005(c)・B-58）。ガードの条件のうち、ロールのほかに「許す状態」「再認証」「最後の操作の扱い」も表が持つ
 * （states・reauth・activity）。ルートは policyFor(番号) だけで宣言し、ロール・状態を直接書かない。
 */
import type { SessionState, UserRole } from './constants.js';

export type Access = 'allow' | 'member' | 'deny';

export interface PermissionEntry {
  /** API 一覧（API 3章）の番号。 */
  id: number;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** `/api/v1` を除いたパス（`{id}` は名前つきの位置）。 */
  path: string;
  /** 認証なしで呼べる（`POST /auth/login`・`GET /notices/active`）。ロールの列は参照用（全員 allow）。 */
  public?: true;
  /** セッションがあれば読み、なくても通す（`POST /auth/logout`。守るものがなく、何も変わらない）。 */
  optionalSession?: true;
  admin: Access;
  member: Access;
  viewer: Access;
  /**
   * 許すセッションの状態（API 2.7）。省略は `ok` だけ。ここにない状態で呼ぶと、制限状態は状態別の 403、
   * `ok` の状態なら 403 FORBIDDEN。
   */
  states?: readonly SessionState[];
  /**
   * 重要な管理操作（SEC-007）。`true`＝ガードが直近5分以内の再認証を要する（403 REAUTH_REQUIRED）。
   * `'conditional'`＝要求の中身・対象で決まるため、ガードではなくハンドラが判定する
   * （#10 管理者の登録、#12 権限の変更、#13・#14 対象が管理者のとき）。
   */
  reauth?: true | 'conditional';
  /** 最後の操作の更新。`always`＝必ず、`none`＝更新しない。省略は 60 秒に1回まで。 */
  activity?: 'always' | 'none';
}

const ADMIN = { admin: 'allow', member: 'deny', viewer: 'deny' } as const;
/** 全員（状態が ok のログイン済み）。範囲は各 API が決める。 */
const ALL = { admin: 'allow', member: 'allow', viewer: 'allow' } as const;
/** 管理者は全プロジェクト、担当者・閲覧者はメンバーのプロジェクトだけ（○(M)）。 */
const SCOPED = { admin: 'allow', member: 'member', viewer: 'member' } as const;
/** 担当者は書き込める（メンバーのプロジェクトだけ。○(M)）、閲覧者は書けない（×）：タスクの登録・編集・移動。 */
const WRITER = { admin: 'allow', member: 'member', viewer: 'deny' } as const;

/** どの状態でも呼べる API（ログアウト・自分の状態の取得）の許す状態。 */
const ANY_STATE = [
  'ok',
  'mfa_verification_required',
  'password_change_required',
  'mfa_enrollment_required',
] as const satisfies readonly SessionState[];

export const PERMISSIONS = [
  // ---- 認証（DES-054。インクリメント1） ----
  { id: 1, method: 'POST', path: '/auth/login', public: true, ...ALL },
  {
    id: 2,
    method: 'POST',
    path: '/auth/logout',
    optionalSession: true,
    ...ALL,
    states: ANY_STATE,
    activity: 'none',
  },
  { id: 3, method: 'GET', path: '/auth/session', ...ALL, states: ANY_STATE, activity: 'always' },
  {
    id: 4,
    method: 'POST',
    path: '/auth/password',
    ...ALL,
    states: ['password_change_required', 'ok'],
  },
  {
    id: 5,
    method: 'POST',
    path: '/auth/mfa/verify',
    ...ADMIN,
    states: ['mfa_verification_required'],
  },
  {
    id: 6,
    method: 'POST',
    path: '/auth/mfa/enroll',
    ...ADMIN,
    states: ['mfa_enrollment_required', 'ok'],
  },
  {
    id: 7,
    method: 'POST',
    path: '/auth/mfa/enroll/confirm',
    ...ADMIN,
    states: ['mfa_enrollment_required', 'ok'],
  },
  { id: 8, method: 'GET', path: '/notices/active', public: true, ...ALL },
  // ---- ユーザー管理（DES-055。インクリメント1）。#10・#12・#13・#14 の再認証は内容・対象で決まる ----
  { id: 9, method: 'GET', path: '/users', ...ADMIN },
  { id: 10, method: 'POST', path: '/users', ...ADMIN, reauth: 'conditional' },
  { id: 11, method: 'GET', path: '/users/{id}', ...ADMIN },
  { id: 12, method: 'PATCH', path: '/users/{id}', ...ADMIN, reauth: 'conditional' },
  { id: 13, method: 'POST', path: '/users/{id}/deactivate', ...ADMIN, reauth: 'conditional' },
  { id: 14, method: 'POST', path: '/users/{id}/activate', ...ADMIN, reauth: 'conditional' },
  { id: 15, method: 'POST', path: '/users/{id}/password-reset', ...ADMIN, reauth: true },
  { id: 16, method: 'POST', path: '/users/{id}/mfa-reset', ...ADMIN, reauth: true },
  { id: 17, method: 'POST', path: '/users/{id}/anonymize', ...ADMIN, reauth: true },
  { id: 18, method: 'GET', path: '/users/directory', ...ALL },
  // ---- プロジェクト・メンバー・工程（DES-056。インクリメント2） ----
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
  // ---- タスク・ビュー（DES-057・058。インクリメント3）。削除は管理者だけ（U-12 暫定） ----
  { id: 33, method: 'GET', path: '/tasks', ...SCOPED },
  { id: 34, method: 'POST', path: '/tasks', ...WRITER },
  { id: 35, method: 'GET', path: '/tasks/{id}', ...SCOPED },
  { id: 36, method: 'PATCH', path: '/tasks/{id}', ...WRITER },
  { id: 37, method: 'POST', path: '/tasks/{id}/move', ...WRITER },
  { id: 38, method: 'DELETE', path: '/tasks/{id}', ...ADMIN },
  { id: 41, method: 'GET', path: '/views/kanban', ...SCOPED },
  // ---- ガント・ダッシュボード・変更履歴・変更確認（DES-058・060・061。インクリメント4） ----
  // #39 は削除済みのタスクを 404 にする（削除済みを含む履歴は #40 で、管理者だけが見る）。
  { id: 39, method: 'GET', path: '/tasks/{id}/history', ...SCOPED },
  { id: 40, method: 'GET', path: '/projects/{id}/history', ...ADMIN },
  { id: 42, method: 'GET', path: '/views/gantt', ...SCOPED },
  { id: 43, method: 'GET', path: '/views/dashboard', ...SCOPED },
  // 20秒ごとのポーリング。無操作60分の判定を延ばさない（NFR-009、ADR-003）。
  { id: 57, method: 'GET', path: '/sync', ...SCOPED, activity: 'none' },
  // ---- CSV の出力・取り込み（DES-062・063。インクリメント5）。出力は全ロール（メンバーの範囲）、取り込みは管理者だけで
  //      作った本人だけが扱える（本人かどうかはルートが判定し、他人のものは 404）。確定 #62 は再認証が必須（SEC-007） ----
  { id: 58, method: 'GET', path: '/tasks/export', ...SCOPED },
  { id: 59, method: 'POST', path: '/csv-imports', ...ADMIN },
  { id: 60, method: 'GET', path: '/csv-imports/{id}', ...ADMIN },
  { id: 61, method: 'PUT', path: '/csv-imports/{id}/assignee-mapping', ...ADMIN },
  { id: 62, method: 'POST', path: '/csv-imports/{id}/commit', ...ADMIN, reauth: true },
  { id: 63, method: 'DELETE', path: '/csv-imports/{id}', ...ADMIN },
  // ---- 設定・お知らせ（DES-059。インクリメント2） ----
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
  // 重要な管理操作の前の再認証（SEC-007。管理者の ok の状態だけ）
  { id: 64, method: 'POST', path: '/auth/reauth', ...ADMIN },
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
