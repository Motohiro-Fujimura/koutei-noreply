/**
 * 設定（状態・区分・期限間近日数）とお知らせ API の入出力のスキーマ（API 4.7、DES-059）。
 * 画面とサーバーで共有する。
 */
import { z } from 'zod';
import { DUE_SOON_DAYS, MAX_LENGTH } from './constants.js';
import type { FieldErrorCode } from './errors.js';
import { userRefSchema } from './projects.js';
import {
  dateTimeSchema,
  pageQuerySchema,
  requiredText,
  uuidSchema,
  versionSchema,
} from './schemas.js';

const typeError = (iss: { input?: unknown }): FieldErrorCode =>
  iss.input === undefined ? 'REQUIRED' : 'INVALID_TYPE';

// ---- 状態・区分・期限間近日数（リクエスト） ----

/** #45 POST /settings/statuses。 */
export const createStatusRequestSchema = z.strictObject({
  name: requiredText({ max: MAX_LENGTH.statusName }),
  isDone: z.boolean({ error: 'INVALID_TYPE' }).optional().default(false),
});
export type CreateStatusRequest = z.infer<typeof createStatusRequestSchema>;

/** #46 PATCH /settings/statuses/{id}。 */
export const updateStatusRequestSchema = z.strictObject({
  version: versionSchema,
  name: requiredText({ max: MAX_LENGTH.statusName }).optional(),
  isDone: z.boolean({ error: 'INVALID_TYPE' }).optional(),
});
export type UpdateStatusRequest = z.infer<typeof updateStatusRequestSchema>;

/** #49 POST /settings/categories。 */
export const createCategoryRequestSchema = z.strictObject({
  name: requiredText({ max: MAX_LENGTH.categoryName }),
});
export type CreateCategoryRequest = z.infer<typeof createCategoryRequestSchema>;

/** #50 PATCH /settings/categories/{id}。 */
export const updateCategoryRequestSchema = z.strictObject({
  version: versionSchema,
  name: requiredText({ max: MAX_LENGTH.categoryName }),
});
export type UpdateCategoryRequest = z.infer<typeof updateCategoryRequestSchema>;

/** #53 PATCH /settings/due-soon-days。0〜14 の整数だけ（-1・15 は OUT_OF_RANGE）。 */
export const updateDueSoonDaysRequestSchema = z.strictObject({
  version: versionSchema,
  value: z
    .number({ error: typeError })
    .int({ error: 'INVALID_TYPE' })
    .min(DUE_SOON_DAYS.min, { error: 'OUT_OF_RANGE' })
    .max(DUE_SOON_DAYS.max, { error: 'OUT_OF_RANGE' }),
});
export type UpdateDueSoonDaysRequest = z.infer<typeof updateDueSoonDaysRequestSchema>;

// ---- 状態・区分・期限間近日数（レスポンス） ----

/** API 4.7 の Status。`taskCount` は管理者だけ。 */
export const statusSchema = z.object({
  id: z.string(),
  name: z.string(),
  isDone: z.boolean(),
  sortOrder: z.number().int(),
  version: z.number().int(),
  taskCount: z.number().int().optional(),
});
export type Status = z.infer<typeof statusSchema>;

/** API 4.7 の Category。`projectCount` は管理者だけ。 */
export const categorySchema = z.object({
  id: z.string(),
  name: z.string(),
  sortOrder: z.number().int(),
  version: z.number().int(),
  projectCount: z.number().int().optional(),
});
export type Category = z.infer<typeof categorySchema>;

export const dueSoonDaysSchema = z.object({ value: z.number().int(), version: z.number().int() });
export type DueSoonDays = z.infer<typeof dueSoonDaysSchema>;

/** #44 GET /settings。`today` は日本時間の日付（端末の時計を使わない）。 */
export const settingsResponseSchema = z.object({
  cursor: z.number().int(),
  today: z.string(),
  statuses: z.array(statusSchema),
  categories: z.array(categorySchema),
  dueSoonDays: dueSoonDaysSchema,
});
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;

/** #47・#51 の応答。 */
export const statusListResponseSchema = z.object({ items: z.array(statusSchema) });
export type StatusListResponse = z.infer<typeof statusListResponseSchema>;
export const categoryListResponseSchema = z.object({ items: z.array(categorySchema) });
export type CategoryListResponse = z.infer<typeof categoryListResponseSchema>;

// ---- お知らせ ----

/** 停止予定の警告のコード（API 4.7 #55。保存はする）。 */
export const NOTICE_WARNING_CODES = [
  'MAINTENANCE_SHORT_NOTICE',
  'MAINTENANCE_OUTSIDE_WINDOW',
] as const;
export type NoticeWarningCode = (typeof NOTICE_WARNING_CODES)[number];

/** 計画停止の予告の最短日数と、保守時間帯（日本時間 22:00〜翌6:00。NFR-023）。 */
export const MAINTENANCE_NOTICE = {
  minDaysAhead: 3,
  windowStartHour: 22,
  windowEndHour: 6,
} as const;

export const noticeWarningSchema = z.object({
  code: z.enum(NOTICE_WARNING_CODES),
  message: z.string(),
});
export type NoticeWarning = z.infer<typeof noticeWarningSchema>;

/** #55 POST /notices。期間・停止予定の前後関係の検査は noticeOrderIssues（PATCH は現在の値と合わせるため）。 */
export const createNoticeRequestSchema = z.strictObject({
  body: requiredText({ max: MAX_LENGTH.noticeBody, multiline: true }),
  displayFrom: dateTimeSchema,
  displayUntil: dateTimeSchema,
  maintenanceStart: dateTimeSchema.nullable().optional(),
  maintenanceEnd: dateTimeSchema.nullable().optional(),
});
export type CreateNoticeRequest = z.infer<typeof createNoticeRequestSchema>;

/**
 * #56 PATCH /notices/{id}。省略＝変更なし。停止予定は null で両方を未入力にできる。
 * `endNow: true` は「今すぐ終了」（SEC-071）：サーバーの現在時刻を表示の終了にする（端末の時計に頼らない）。
 * 予約中のお知らせでは表示の開始も現在の直前に寄せるので、予約の取り消しにも使える。日時の項目とは併用できない。
 */
export const updateNoticeRequestSchema = z
  .strictObject({
    version: versionSchema,
    body: requiredText({ max: MAX_LENGTH.noticeBody, multiline: true }).optional(),
    displayFrom: dateTimeSchema.optional(),
    displayUntil: dateTimeSchema.optional(),
    maintenanceStart: dateTimeSchema.nullable().optional(),
    maintenanceEnd: dateTimeSchema.nullable().optional(),
    endNow: z.literal(true, { error: 'INVALID_FORMAT' }).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.endNow !== true) return;
    for (const field of [
      'displayFrom',
      'displayUntil',
      'maintenanceStart',
      'maintenanceEnd',
    ] as const) {
      if (v[field] !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'INVALID_FORMAT',
          path: ['endNow'],
          input: v[field],
        });
      }
    }
  });
export type UpdateNoticeRequest = z.infer<typeof updateNoticeRequestSchema>;

/**
 * お知らせの値の前後関係（登録・更新「後」の値で検査する）。
 * 表示期間は開始 < 終了（DB の CHECK と同じく同時刻も不可）、停止予定は両方あるか両方ない・開始 < 終了。
 */
export function noticeOrderIssues(v: {
  displayFrom: Date;
  displayUntil: Date;
  maintenanceStart: Date | null;
  maintenanceEnd: Date | null;
}): { field: string; code: FieldErrorCode }[] {
  const issues: { field: string; code: FieldErrorCode }[] = [];
  if (v.displayFrom >= v.displayUntil) {
    issues.push({ field: 'displayUntil', code: 'DATETIME_ORDER' });
  }
  if (v.maintenanceStart !== null && v.maintenanceEnd === null) {
    issues.push({ field: 'maintenanceEnd', code: 'REQUIRED' });
  } else if (v.maintenanceStart === null && v.maintenanceEnd !== null) {
    issues.push({ field: 'maintenanceStart', code: 'REQUIRED' });
  } else if (
    v.maintenanceStart !== null &&
    v.maintenanceEnd !== null &&
    v.maintenanceStart >= v.maintenanceEnd
  ) {
    issues.push({ field: 'maintenanceEnd', code: 'DATETIME_ORDER' });
  }
  return issues;
}

/** #54 GET /notices のクエリ。`limit` 既定 50・最大 200（API 2.3）。 */
export const listNoticesQuerySchema = pageQuerySchema({ defaultLimit: 50, maxLimit: 200 });
export type ListNoticesQuery = z.infer<typeof listNoticesQuerySchema>;

// ---- お知らせ（レスポンス） ----

/** API 4.7 の Notice（管理用）。 */
export const noticeSchema = z.object({
  id: z.string(),
  body: z.string(),
  displayFrom: z.string(),
  displayUntil: z.string(),
  maintenanceStart: z.string().nullable(),
  maintenanceEnd: z.string().nullable(),
  createdBy: userRefSchema,
  version: z.number().int(),
  updatedAt: z.string(),
});
export type Notice = z.infer<typeof noticeSchema>;

export const noticeListResponseSchema = z.object({
  items: z.array(noticeSchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type NoticeListResponse = z.infer<typeof noticeListResponseSchema>;

/** #55・#56 の応答。 */
export const noticeWithWarningsSchema = z.object({
  notice: noticeSchema,
  warnings: z.array(noticeWarningSchema),
});
export type NoticeWithWarnings = z.infer<typeof noticeWithWarningsSchema>;

/** #8 GET /notices/active の1件（認証なしで返す。個人情報・登録者は含めない）。 */
export const activeNoticeSchema = z.object({
  id: z.string(),
  body: z.string(),
  displayFrom: z.string(),
  displayUntil: z.string(),
  maintenanceStart: z.string().nullable(),
  maintenanceEnd: z.string().nullable(),
});
export type ActiveNotice = z.infer<typeof activeNoticeSchema>;

export const activeNoticesResponseSchema = z.object({ items: z.array(activeNoticeSchema) });
export type ActiveNoticesResponse = z.infer<typeof activeNoticesResponseSchema>;

// ---- 状態・区分の一括保存（RV2-002。SCR-15 の［変更を保存］） ----

/**
 * 一括保存の1行。既存の行は `id` と `version` の両方、新しい行は両方なし。
 * どちらか片方だけの行は、足りない側を REQUIRED にする。
 */
function checkBulkRowIdentity(
  row: { id?: string | undefined; version?: number | undefined },
  ctx: z.RefinementCtx,
): void {
  if (row.id !== undefined && row.version === undefined) {
    ctx.addIssue({ code: 'custom', message: 'REQUIRED', path: ['version'], input: undefined });
  } else if (row.id === undefined && row.version !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'REQUIRED', path: ['id'], input: undefined });
  }
}

/** #65 PUT /settings/statuses の1行。 */
export const bulkStatusRowSchema = z
  .strictObject({
    id: uuidSchema.optional(),
    version: versionSchema.optional(),
    name: requiredText({ max: MAX_LENGTH.statusName }),
    // 省略は許さない（設計 v0.11。RV2-017(c)）：完了扱いの指定漏れを黙って false にしない。
    isDone: z.boolean({ error: typeError }),
  })
  .superRefine(checkBulkRowIdentity);
export type BulkStatusRow = z.infer<typeof bulkStatusRowSchema>;

/** #66 PUT /settings/categories の1行。 */
export const bulkCategoryRowSchema = z
  .strictObject({
    id: uuidSchema.optional(),
    version: versionSchema.optional(),
    name: requiredText({ max: MAX_LENGTH.categoryName }),
  })
  .superRefine(checkBulkRowIdentity);
export type BulkCategoryRow = z.infer<typeof bulkCategoryRowSchema>;

/** 一括保存の行数の上限（サーバーの負荷の上限。状態の数の検査は STATUS_COUNT でサーバーが行う）。 */
export const BULK_SETTINGS_MAX_ITEMS = 1_000;

/**
 * 画面が読み込んだ設定の変更番号（#44 の cursor）。要求にない有効な行がこの番号より後に作られた・変更されていたら、
 * 他の管理者の行を黙って削除しないよう 409 にする。
 */
const baseCursorSchema = z
  .number({ error: typeError })
  .int({ error: 'INVALID_TYPE' })
  .min(0, { error: 'OUT_OF_RANGE' });

/**
 * #65 PUT /settings/statuses：望ましい一覧の全体を表示順に送る。
 * 一覧にない既存の行は削除、並び順は 1..n。1つでも条件を満たさなければ何も反映しない（原子的）。
 */
export const bulkStatusesRequestSchema = z.strictObject({
  baseCursor: baseCursorSchema,
  items: z
    .array(bulkStatusRowSchema, { error: typeError })
    .max(BULK_SETTINGS_MAX_ITEMS, { error: 'TOO_LONG' }),
});
export type BulkStatusesRequest = z.infer<typeof bulkStatusesRequestSchema>;

/** #66 PUT /settings/categories。形は #65 と同じ（isDone はない）。 */
export const bulkCategoriesRequestSchema = z.strictObject({
  baseCursor: baseCursorSchema,
  items: z
    .array(bulkCategoryRowSchema, { error: typeError })
    .max(BULK_SETTINGS_MAX_ITEMS, { error: 'TOO_LONG' }),
});
export type BulkCategoriesRequest = z.infer<typeof bulkCategoriesRequestSchema>;

/** #65・#66 の応答：新しい一覧の全体と、設定の変更番号（SCR-15 が `GET /settings` を取り直さずに済むように）。 */
export const bulkStatusesResponseSchema = z.object({
  items: z.array(statusSchema),
  cursor: z.number().int(),
});
export type BulkStatusesResponse = z.infer<typeof bulkStatusesResponseSchema>;
export const bulkCategoriesResponseSchema = z.object({
  items: z.array(categorySchema),
  cursor: z.number().int(),
});
export type BulkCategoriesResponse = z.infer<typeof bulkCategoriesResponseSchema>;
