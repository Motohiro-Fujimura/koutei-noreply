/**
 * @app/shared の窓口（単一の import 口）。画面のコードは必ずこのモジュール経由で共有の型・定数を使う。
 *
 * - サーバーと共有するもの（エラーコード一覧・ロール）は `@app/shared` から再公開する。
 * - `@app/shared` にないもの（画面幅の定数・ポーリング間隔）は、ここに定義する。
 * - 受信するエラー本文の型（ProblemDetails・FieldError）は、将来コードが増えても壊れないよう
 *   code を文字列で受ける緩い型にしている（詳細設計 API 2.4：未知の値は無視する）。
 */
import {
  ENROLL_CODE_LENGTH,
  ERROR_CODES,
  STRONG_ENROLL_CODE_LENGTH,
  type ErrorCode as KnownErrorCode,
  type UserRole,
} from '@app/shared';

export { ENROLL_CODE_LENGTH, ERROR_CODES, STRONG_ENROLL_CODE_LENGTH };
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
  /** 所属タスクのある工程の削除（PROCESS_HAS_TASKS）・使用中の状態の削除（STATUS_IN_USE）の件数 */
  taskCount?: number;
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
export {
  DUE_SOON_DAYS,
  LOGIN_ID_PATTERN,
  MAX_LENGTH,
  STATUS_COUNT,
  USER_ROLES,
  accessOf,
  isUuid,
  passwordShapeIssues,
} from '@app/shared';

/**
 * ---- インクリメント2（プロジェクト・工程・設定・お知らせ）の型 ----
 * 応答の形は `@app/shared` の zod スキーマから導いた型を再公開する（API 2.2・4.3・4.7。実装メモ W2-1）。
 * 状態・区分・名簿は、画面の中での呼び名に合わせた別名も出す。
 */
export type {
  ActiveNotice,
  Category as SettingCategory,
  CategoryRef,
  DirectoryEntry as DirectoryItem,
  Notice,
  NoticeWarning,
  BulkCategoriesResponse,
  BulkStatusesResponse,
  DueSoonDays,
  Process,
  ProcessListItem,
  Project,
  ProjectListItem,
  ProjectMember,
  SettingsResponse,
  Status as SettingStatus,
  UserRef,
} from '@app/shared';

/**
 * ---- インクリメント3（タスクとビュー）の型・規則 ----
 * 応答の形・予実差異・期限の判定は `@app/shared` のものを使う（API 2.2・4.4・4.5。実装メモ W3-1・W3-2）。
 */
export type {
  KanbanCard,
  KanbanColumn,
  KanbanResponse,
  StatusRef,
  Task,
  TaskListItem,
  TaskListResponse,
} from '@app/shared';
export { dueState, hoursVariance } from '@app/shared';

/**
 * ---- インクリメント4（ガント・ダッシュボード・変更履歴・変更確認）の型 ----
 * 応答の形は `@app/shared` の `views.ts`（API 4.5・4.6・4.8。実装メモ W4-2）。
 */
export type {
  DashboardProject,
  DashboardResponse,
  DashboardTask,
  GanttItem,
  GanttResponse,
  HistoryEntry,
  HistoryResponse,
  SecurityEvent,
  SecurityEventKind,
  SyncGlobalKey,
  SyncResponse,
} from '@app/shared';

/**
 * ---- インクリメント5（CSV 出力・取り込み）の型・定数 ----
 * 取り込みの応答の形・上限は `@app/shared` の `csv.ts`（API 4.9・4.10。実装メモ W5-1）。
 */
export type {
  CommitImportResponse,
  ImportCommitResult,
  ImportSummary,
  ImportWarning,
} from '@app/shared';
export { CSV_LIMITS } from '@app/shared';
