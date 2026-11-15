/**
 * エラーコード一覧と RFC 9457（Problem Details）の形。
 * 根拠：ADR-009、詳細設計_API.md 2.5・2.6。コードの追加は互換のある変更（2.4）。
 */
import { z } from 'zod';

interface ErrorDef {
  readonly status: number;
  /** 利用者にそのまま見せられる日本語の題。内部情報を入れない。 */
  readonly title: string;
}

export const ERROR_DEFS = {
  VALIDATION_FAILED: { status: 400, title: '入力内容に誤りがあります' },
  MALFORMED_REQUEST: { status: 400, title: '要求の形式が正しくありません' },
  CSV_VALIDATION_FAILED: { status: 400, title: 'CSV の内容に誤りがあります' },
  IMPORT_MAPPING_INCOMPLETE: { status: 400, title: '担当者の対応付けが済んでいません' },
  IMPORT_MEMO_OVERFLOW: { status: 400, title: 'メモが上限の文字数を超える行があります' },
  CURRENT_PASSWORD_INCORRECT: { status: 400, title: '現在のパスワードが違います' },
  UNAUTHENTICATED: { status: 401, title: 'ログインが必要です' },
  LOGIN_FAILED: { status: 401, title: 'ログイン ID またはパスワードが違います' },
  ACCOUNT_LOCKED: { status: 401, title: '一時的にログインできません' },
  INITIAL_PASSWORD_EXPIRED: { status: 401, title: '初期パスワードの有効期限が切れています' },
  MFA_CODE_INVALID: { status: 401, title: '確認コードが正しくありません' },
  MFA_ENROLLMENT_CODE_INVALID: { status: 401, title: '登録コードが正しくありません' },
  MFA_ENROLLMENT_CODE_EXPIRED: { status: 401, title: '登録コードの有効期限が切れています' },
  FORBIDDEN: { status: 403, title: 'この操作を行う権限がありません' },
  PASSWORD_CHANGE_REQUIRED: { status: 403, title: 'パスワードの変更が必要です' },
  MFA_VERIFICATION_REQUIRED: { status: 403, title: '第二要素の確認が必要です' },
  MFA_ENROLLMENT_REQUIRED: { status: 403, title: '第二要素の登録が必要です' },
  CSRF_TOKEN_INVALID: { status: 403, title: '画面を読み込み直してからやり直してください' },
  REAUTH_REQUIRED: { status: 403, title: '確認コードの再入力が必要です' },
  SELF_OPERATION_NOT_ALLOWED: { status: 403, title: '自分自身にはこの操作を行えません' },
  NOT_FOUND: { status: 404, title: '対象が見つかりません' },
  VERSION_CONFLICT: { status: 409, title: '他の人が先に更新しています' },
  PROJECT_ARCHIVED: { status: 409, title: 'アーカイブ中のプロジェクトは変更できません' },
  STATUS_IN_USE: { status: 409, title: 'タスクが残っている状態は削除できません' },
  STATUS_COUNT_OUT_OF_RANGE: { status: 409, title: '状態の数は2〜10個にしてください' },
  STATUS_DONE_REQUIRED: { status: 409, title: '完了扱いの状態を1つ以上残してください' },
  CATEGORY_IN_USE: { status: 409, title: 'プロジェクトが使っている区分は削除できません' },
  PROCESS_HAS_TASKS: { status: 409, title: 'タスクが残っている工程は削除できません' },
  DUPLICATE_VALUE: { status: 409, title: '同じ値がすでに登録されています' },
  POSITION_STALE: { status: 409, title: '並びが変わっています。最新の状態を読み込んでください' },
  USER_ACTIVE: { status: 409, title: '有効な利用者は匿名化できません' },
  USER_ANONYMIZED: { status: 409, title: '匿名化済みの利用者には行えない操作です' },
  MFA_ALREADY_ENROLLED: { status: 409, title: '第二要素はすでに登録済みです' },
  MFA_ENROLLMENT_NOT_STARTED: { status: 409, title: '第二要素の登録が始まっていません' },
  IMPORT_EXPIRED: { status: 409, title: '取り込みの有効期限が切れています' },
  IMPORT_ALREADY_COMMITTED: { status: 409, title: 'この取り込みは確定済みです' },
  IMPORT_IN_PROGRESS: { status: 409, title: '他の取り込みを確定中です' },
  IMPORT_STALE: {
    status: 409,
    title: '設定が変わったため確定できません。もう一度アップロードしてください',
  },
  FILE_TOO_LARGE: { status: 413, title: 'ファイルが大きすぎます（上限 5MB）' },
  // JSON 本文の上限（1MB）超過用。FILE_TOO_LARGE は CSV のアップロード専用（RV0-012。互換のある追加）。
  PAYLOAD_TOO_LARGE: { status: 413, title: '送信する内容が大きすぎます' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, title: '対応していない形式です' },
  RATE_LIMITED: {
    status: 429,
    title: '操作の回数が多すぎます。しばらくしてからやり直してください',
  },
  INTERNAL_ERROR: { status: 500, title: 'システムエラーが発生しました' },
  MAINTENANCE: { status: 503, title: 'ただいま保守中です' },
  SERVICE_BUSY: { status: 503, title: '混み合っています。もう一度操作してください' },
} as const satisfies Record<string, ErrorDef>;

export type ErrorCode = keyof typeof ERROR_DEFS;

export const ERROR_CODES = Object.keys(ERROR_DEFS) as ErrorCode[];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_DEFS, value);
}

export function statusOf(code: ErrorCode): number {
  return ERROR_DEFS[code].status;
}

export function titleOf(code: ErrorCode): string {
  return ERROR_DEFS[code].title;
}

/** `type` は `/problems/<code を小文字ハイフン区切りにしたもの>`（API 2.5）。 */
export function problemTypeOf(code: ErrorCode): string {
  return `/problems/${code.toLowerCase().replaceAll('_', '-')}`;
}

/** VALIDATION_FAILED の errors[].code（API 2.6.1）。 */
export const FIELD_ERROR_CODES = [
  'REQUIRED',
  'INVALID_TYPE',
  'INVALID_FORMAT',
  'TOO_LONG',
  'TOO_SHORT',
  'OUT_OF_RANGE',
  'DECIMAL_SCALE',
  'DATE_ORDER',
  'DATETIME_ORDER',
  'INVALID_REFERENCE',
  'NOT_A_MEMBER',
  'USER_INACTIVE',
  'UNKNOWN_FIELD',
  'DUPLICATE',
  'ORDER_MISMATCH',
  'PASSWORD_TOO_SHORT',
  'PASSWORD_TOO_LONG',
  'PASSWORD_NEEDS_LETTER_AND_DIGIT',
  'PASSWORD_SAME_AS_LOGIN_ID',
  'PASSWORD_SAME_AS_CURRENT',
  'PASSWORD_TOO_COMMON',
  'PASSWORD_BREACHED',
] as const;
export type FieldErrorCode = (typeof FIELD_ERROR_CODES)[number];

export function isFieldErrorCode(value: unknown): value is FieldErrorCode {
  return typeof value === 'string' && (FIELD_ERROR_CODES as readonly string[]).includes(value);
}

export const fieldErrorSchema = z.object({
  field: z.string(),
  code: z.enum(FIELD_ERROR_CODES),
  message: z.string(),
});
export type FieldError = z.infer<typeof fieldErrorSchema>;

/** CSV の行ごとのエラー（API 2.5。コードの詳細は 5.4。取り込みの増分で拡張する）。 */
export const csvRowErrorSchema = z.object({
  row: z.number().int().nullable(),
  no: z.string().nullable(),
  field: z.string().nullable(),
  value: z.string().nullable(),
  code: z.string(),
  message: z.string(),
  hint: z.string().optional(),
});
export type CsvRowError = z.infer<typeof csvRowErrorSchema>;

export const problemDetailsSchema = z.looseObject({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  code: z.enum(Object.keys(ERROR_DEFS) as [ErrorCode, ...ErrorCode[]]),
  requestId: z.string(),
  errors: z.array(z.union([fieldErrorSchema, csvRowErrorSchema])).optional(),
  conflict: z.unknown().optional(),
  retryAfterSeconds: z.number().int().optional(),
});
export type ProblemDetails = z.infer<typeof problemDetailsSchema>;

export const PROBLEM_CONTENT_TYPE = 'application/problem+json; charset=utf-8';

/**
 * CSV の行ごとのエラーコード（API 5.4）のうち、共有で使うもの。取り込みのインクリメントで全体を拡張する。
 * TEXT_INVALID_CHAR：1行の列に改行・制御文字がある（改行を許す列は memo だけ。設計 v0.5）。
 */
export const CSV_ROW_ERROR_CODES = ['TEXT_INVALID_CHAR'] as const;
export type CsvRowErrorCode = (typeof CSV_ROW_ERROR_CODES)[number];
