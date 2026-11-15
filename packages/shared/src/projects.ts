/**
 * プロジェクト・メンバー・工程 API の入出力のスキーマ（API 4.3、DES-056）。
 * 画面とサーバーで共有する。入力の違反は issue のメッセージに機械判定用のコードを入れる（schemas.ts と同じ方針）。
 */
import { z } from 'zod';
import { MAX_LENGTH } from './constants.js';
import type { FieldErrorCode } from './errors.js';
import {
  dateOnlySchema,
  isOrdered,
  optionalText,
  requiredText,
  uuidSchema,
  versionSchema,
} from './schemas.js';

const typeError = (iss: { input?: unknown }): FieldErrorCode =>
  iss.input === undefined ? 'REQUIRED' : 'INVALID_TYPE';

// ---- リクエスト ----

/** 終了日 < 開始日は DATE_ORDER（項目は endDate。API 2.6.1）。どちらかが無ければ検査しない。 */
function checkDateOrder(
  v: { startDate?: string | null | undefined; endDate?: string | null | undefined },
  ctx: z.RefinementCtx,
): void {
  if (!isOrdered(v.startDate, v.endDate)) {
    ctx.addIssue({ code: 'custom', message: 'DATE_ORDER', path: ['endDate'], input: v.endDate });
  }
}

const projectNameSchema = requiredText({ max: MAX_LENGTH.projectName });
const projectDescriptionSchema = optionalText({ max: MAX_LENGTH.description, multiline: true });
const nullableDateSchema = dateOnlySchema.nullable();

/** #20 POST /projects。 */
export const createProjectRequestSchema = z
  .strictObject({
    name: projectNameSchema,
    categoryId: uuidSchema,
    description: projectDescriptionSchema.optional(),
    startDate: nullableDateSchema.optional(),
    endDate: nullableDateSchema.optional(),
  })
  .superRefine(checkDateOrder);
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;

/** #22 PATCH /projects/{id}。省略＝変更なし、null＝未入力にする（必須項目の null は不可）。 */
export const updateProjectRequestSchema = z
  .strictObject({
    version: versionSchema,
    name: projectNameSchema.optional(),
    categoryId: uuidSchema.optional(),
    description: projectDescriptionSchema.optional(),
    startDate: nullableDateSchema.optional(),
    endDate: nullableDateSchema.optional(),
  })
  .superRefine(checkDateOrder);
export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

/** 真偽のクエリ（`true`／`false` の文字列）。 */
const booleanQuery = z
  .enum(['true', 'false'], { error: 'INVALID_FORMAT' })
  .transform((v) => v === 'true');

/** #19 GET /projects のクエリ。 */
export const listProjectsQuerySchema = z.strictObject({
  includeArchived: booleanQuery.optional().default(false),
});
export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

/** #26 POST /projects/{id}/members。 */
export const addMemberRequestSchema = z.strictObject({ userId: uuidSchema });
export type AddMemberRequest = z.infer<typeof addMemberRequestSchema>;

/** #29 POST /projects/{id}/processes。親の工程を指す項目はない（工程の下に工程は作れない。REQ-013）。 */
export const createProcessRequestSchema = z.strictObject({
  name: requiredText({ max: MAX_LENGTH.processName }),
});
export type CreateProcessRequest = z.infer<typeof createProcessRequestSchema>;

/** #31 PATCH /processes/{id}。 */
export const updateProcessRequestSchema = z.strictObject({
  version: versionSchema,
  name: requiredText({ max: MAX_LENGTH.processName }),
});
export type UpdateProcessRequest = z.infer<typeof updateProcessRequestSchema>;

/** 並べ替えの要求（#30・#47・#51）：現在の全件を新しい順に、各行の版番号とともに。 */
export const REORDER_MAX_ITEMS = 1_000;
export const reorderRequestSchema = z.strictObject({
  items: z
    .array(z.strictObject({ id: uuidSchema, version: versionSchema }), { error: typeError })
    .max(REORDER_MAX_ITEMS, { error: 'TOO_LONG' }),
});
export type ReorderRequest = z.infer<typeof reorderRequestSchema>;

/** `?version=` の整数（クエリは文字列で届く）。 */
export const versionQuerySchema = z
  .string({ error: typeError })
  .regex(/^\d+$/, { error: 'INVALID_FORMAT' })
  .transform(Number)
  .pipe(versionSchema);

/** DELETE のクエリ：`version`（必須）。#48・#52。 */
export const deleteQuerySchema = z.strictObject({ version: versionQuerySchema });
export type DeleteQuery = z.infer<typeof deleteQuerySchema>;

/** #32 DELETE /processes/{id} のクエリ。`moveTasksToNone` の既定は false。 */
export const deleteProcessQuerySchema = z.strictObject({
  version: versionQuerySchema,
  moveTasksToNone: booleanQuery.optional().default(false),
});
export type DeleteProcessQuery = z.infer<typeof deleteProcessQuerySchema>;

// ---- レスポンス ----

export const userRefSchema = z.object({ id: z.string(), displayName: z.string() });
export type UserRef = z.infer<typeof userRefSchema>;

export const categoryRefSchema = z.object({ id: z.string(), name: z.string() });
export type CategoryRef = z.infer<typeof categoryRefSchema>;

/** API 2.2 の Project。 */
export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: categoryRefSchema,
  description: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  isArchived: z.boolean(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUpdatedBy: userRefSchema.nullable(),
  version: z.number().int(),
});
export type Project = z.infer<typeof projectSchema>;

/** #19 の1件。件数・進捗率は削除済みのタスクを除く。進捗率はタスクがなければ null。 */
export const projectListItemSchema = projectSchema.extend({
  memberCount: z.number().int(),
  taskCount: z.number().int(),
  progressPercent: z.number().int().nullable(),
});
export type ProjectListItem = z.infer<typeof projectListItemSchema>;

export const projectListResponseSchema = z.object({
  items: z.array(projectListItemSchema),
  cursor: z.number().int(),
});
export type ProjectListResponse = z.infer<typeof projectListResponseSchema>;

/** API 2.2 の Process。 */
export const processSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  sortOrder: z.number().int(),
  version: z.number().int(),
  updatedAt: z.string(),
  lastUpdatedBy: userRefSchema.nullable(),
});
export type Process = z.infer<typeof processSchema>;

/** #28 の1件。`taskCount` は削除されていないタスクの数（API v0.8）。 */
export const processListItemSchema = processSchema.extend({ taskCount: z.number().int() });
export type ProcessListItem = z.infer<typeof processListItemSchema>;

export const processListResponseSchema = z.object({ items: z.array(processListItemSchema) });
export type ProcessListResponse = z.infer<typeof processListResponseSchema>;

/** #25 の1件。`role` は管理者だけに返す。 */
export const projectMemberSchema = z.object({
  user: z.object({ id: z.string(), displayName: z.string(), isActive: z.boolean() }),
  role: z.enum(['admin', 'member', 'viewer']).optional(),
  addedAt: z.string(),
});
export type ProjectMember = z.infer<typeof projectMemberSchema>;

export const projectMemberListResponseSchema = z.object({ items: z.array(projectMemberSchema) });
export type ProjectMemberListResponse = z.infer<typeof projectMemberListResponseSchema>;

/** #26 の応答。 */
export const addMemberResponseSchema = z.object({
  user: z.object({ id: z.string(), displayName: z.string(), isActive: z.boolean() }),
  addedAt: z.string(),
});
export type AddMemberResponse = z.infer<typeof addMemberResponseSchema>;
