/**
 * @app/shared の窓口（単一の import 口）。画面のコードは必ずこのモジュール経由で共有の型・定数を使う。
 *
 * - サーバーと共有するもの（エラーコード一覧・ロール）は `@app/shared` から再公開する。
 * - `@app/shared` にないもの（画面幅の定数・ポーリング間隔）は、ここに定義する。
 * - 受信するエラー本文の型（ProblemDetails・FieldError）は、将来コードが増えても壊れないよう
 *   code を文字列で受ける緩い型にしている（詳細設計 API 2.4：未知の値は無視する）。
 */
import { ERROR_CODES, type ErrorCode as KnownErrorCode, type UserRole } from '@app/shared';

export { ERROR_CODES };
export type { KnownErrorCode };
export type Role = UserRole;

export type {
  MfaEnrollment,
  Session,
  SessionState,
  User,
  UserWithEnrollmentCode,
} from '@app/shared';

/** 画面側で作る code（サーバーは返さない）。 */
export type ClientErrorCode = 'NETWORK_ERROR' | 'UNKNOWN_ERROR';

export type ErrorCode = KnownErrorCode | ClientErrorCode | (string & {});

export interface FieldError {
  field: string | null;
  code: string;
  message: string;
  /** CSV の検査エラーの場合のみ */
  row?: number | null;
  no?: string | number | null;
  value?: string | null;
  hint?: string;
}

export interface ConflictInfo {
  resource: string;
  id: string;
  deleted: boolean;
  currentVersion: number;
  /** 最終更新者がいない（CLI・seed・ops_reset_mfa）ときは null（B-25⑦） */
  lastUpdatedBy: { id: string; displayName: string } | null;
  lastUpdatedAt: string;
  current: unknown;
}

/** RFC 9457 + code（詳細設計 API 2.5） */
export interface ProblemDetails {
  type?: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  code: string;
  requestId?: string;
  /** ロック中の再試行までの秒数（ACCOUNT_LOCKED。ヘッダー Retry-After と同じ） */
  retryAfterSeconds?: number;
  errors?: FieldError[];
  conflict?: ConflictInfo;
}

/** 画面幅の判定値（詳細設計 画面 10.1。CSS と matchMedia で同じ値を使う 1か所の定数）。 */
export const PHONE_MAX_WIDTH = 767;
export const PC_MIN_WIDTH = 1280;

/** 変更確認のポーリング間隔（ADR-005：20秒） */
export const POLL_INTERVAL_MS = 20_000;

/**
 * ---- インクリメント1（認証・ユーザー管理）で使う型・規則 ----
 * パスワード・ログイン ID の検査は共有パッケージの規則をそのまま使う（設計 6.2）。
 * Session・User などの型は `@app/shared` の zod スキーマから導いたものを再公開している（RV1-004）。
 */
export { LOGIN_ID_PATTERN, MAX_LENGTH, USER_ROLES, passwordShapeIssues } from '@app/shared';
