/**
 * タスク・ビュー API の入出力のスキーマと、タスクの業務規則（API 4.4・4.5、データ編 2.12。DES-057・058）。
 * 画面とサーバーで共有する。入力の違反は issue のメッセージに機械判定用のコードを入れる（schemas.ts と同じ方針）。
 */
import { z } from 'zod';
import { MAX_LENGTH } from './constants.js';
import type { FieldErrorCode } from './errors.js';
import { categoryRefSchema, userRefSchema } from './projects.js';
import {
  dateOnlySchema,
  dateTimeMinuteSchema,
  hoursSchema,
  isOrdered,
  optionalText,
  pageQuerySchemaParts,
  progressSchema,
  requiredText,
  uuidSchema,
  versionSchema,
} from './schemas.js';

const typeError = (iss: { input?: unknown }): FieldErrorCode =>
  iss.input === undefined ? 'REQUIRED' : 'INVALID_TYPE';

// ---- リクエスト（登録・編集。API 4.4 の表） ----

const taskNameSchema = requiredText({ max: MAX_LENGTH.taskName });
/** メモは複数行（LF 可。CR LF・CR は LF に統一）。受け付けない文字は複数行の集合（API v0.10）。 */
const taskMemoSchema = optionalText({ max: MAX_LENGTH.memo, multiline: true });
const nullableDate = dateOnlySchema.nullable();
const nullableHours = hoursSchema.nullable();
const nullableUuid = uuidSchema.nullable();
const nullableDateTime = dateTimeMinuteSchema.nullable();

/**
 * 予定終了日 < 予定開始日は DATE_ORDER（項目は plannedEndDate）、実績終了 < 実績開始は DATETIME_ORDER
 * （項目は actualEndAt）。どちらかが無ければ検査しない（PATCH で片方だけ送られた場合は、サーバーが保存済みの値と
 * 合わせて同じ検査を行う。`taskOrderIssues`）。
 */
function checkTaskOrders(
  v: {
    plannedStartDate?: string | null | undefined;
    plannedEndDate?: string | null | undefined;
    actualStartAt?: Date | null | undefined;
    actualEndAt?: Date | null | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  for (const issue of taskOrderIssues(v)) {
    ctx.addIssue({ code: 'custom', message: issue.code, path: [issue.field], input: undefined });
  }
}

/** 日程・実績日時の前後の検査（登録・編集の入力、編集後の値の両方で使う）。 */
export function taskOrderIssues(v: {
  plannedStartDate?: string | null | undefined;
  plannedEndDate?: string | null | undefined;
  actualStartAt?: Date | null | undefined;
  actualEndAt?: Date | null | undefined;
}): { field: 'plannedEndDate' | 'actualEndAt'; code: 'DATE_ORDER' | 'DATETIME_ORDER' }[] {
  const out: { field: 'plannedEndDate' | 'actualEndAt'; code: 'DATE_ORDER' | 'DATETIME_ORDER' }[] =
    [];
  if (!isOrdered(v.plannedStartDate, v.plannedEndDate)) {
    out.push({ field: 'plannedEndDate', code: 'DATE_ORDER' });
  }
  if (!isOrdered(v.actualStartAt, v.actualEndAt)) {
    out.push({ field: 'actualEndAt', code: 'DATETIME_ORDER' });
  }
  return out;
}

/** #34 POST /tasks。省略した任意項目は「未入力」（statusId は先頭の状態、progress は 0）。 */
export const createTaskRequestSchema = z
  .strictObject({
    projectId: uuidSchema,
    name: taskNameSchema,
    statusId: uuidSchema.optional(),
    processId: nullableUuid.optional(),
    plannedStartDate: nullableDate.optional(),
    plannedEndDate: nullableDate.optional(),
    plannedHours: nullableHours.optional(),
    actualHours: nullableHours.optional(),
    plannedAssigneeId: nullableUuid.optional(),
    actualAssigneeId: nullableUuid.optional(),
    actualStartAt: nullableDateTime.optional(),
    actualEndAt: nullableDateTime.optional(),
    progress: progressSchema.optional(),
    memo: taskMemoSchema.optional(),
  })
  .superRefine(checkTaskOrders);
export type CreateTaskRequest = z.infer<typeof createTaskRequestSchema>;

/**
 * #36 PATCH /tasks/{id}。`version` 必須、変える項目だけを送る（省略＝変更なし、null＝未入力にする）。
 * `projectId` は指定不可（未知の項目 UNKNOWN_FIELD。プロジェクトは変更できない。P-6）。
 * 必須項目（name・statusId）の null は不可。
 */
export const updateTaskRequestSchema = z
  .strictObject({
    version: versionSchema,
    name: taskNameSchema.optional(),
    statusId: uuidSchema.optional(),
    processId: nullableUuid.optional(),
    plannedStartDate: nullableDate.optional(),
    plannedEndDate: nullableDate.optional(),
    plannedHours: nullableHours.optional(),
    actualHours: nullableHours.optional(),
    plannedAssigneeId: nullableUuid.optional(),
    actualAssigneeId: nullableUuid.optional(),
    actualStartAt: nullableDateTime.optional(),
    actualEndAt: nullableDateTime.optional(),
    progress: progressSchema.optional(),
    memo: taskMemoSchema.optional(),
  })
  .superRefine(checkTaskOrders);
export type UpdateTaskRequest = z.infer<typeof updateTaskRequestSchema>;

/**
 * #37 POST /tasks/{id}/move。`afterTaskId`＝直前（その下に入る）、`beforeTaskId`＝直後（その上に入る）のカード。
 * どちらもなければ移動先の列の末尾。
 */
export const moveTaskRequestSchema = z.strictObject({
  version: versionSchema,
  statusId: uuidSchema,
  beforeTaskId: uuidSchema.optional(),
  afterTaskId: uuidSchema.optional(),
});
export type MoveTaskRequest = z.infer<typeof moveTaskRequestSchema>;

// ---- クエリ（#33・#41 の共通の絞り込み。API 4.5） ----

export const TASK_LIST_LIMIT = { default: 100, max: 1_000 } as const;
/** `projectId` の繰り返しの上限（API 4.5。D-06）。 */
export const TASK_FILTER_MAX_PROJECTS = 50;

/** `GET /tasks` で並べ替えに使える項目（API 2.3）。 */
export const TASK_SORT_FIELDS = [
  'no',
  'projectCategory',
  'projectName',
  'process',
  'name',
  'status',
  'plannedStartDate',
  'plannedEndDate',
  'plannedHours',
  'plannedAssignee',
  'actualAssignee',
  'actualStartAt',
  'actualEndAt',
  'actualHours',
  'hoursVariance',
  'progress',
  'updatedAt',
] as const;
export type TaskSortField = (typeof TASK_SORT_FIELDS)[number];

const booleanQuery = z
  .enum(['true', 'false'], { error: 'INVALID_FORMAT' })
  .transform((v) => v === 'true');

/** 繰り返せるクエリ（1つなら文字列、複数なら配列で届く）。 */
export function repeatableQuery<T extends z.ZodType>(item: T, max: number) {
  return z.preprocess(
    (v) => (v === undefined || Array.isArray(v) ? v : [v]),
    z.array(item, { error: typeError }).max(max, { error: 'TOO_LONG' }),
  );
}

/** `sort=<項目>:<asc｜desc>`。 */
export const taskSortSchema = z.string({ error: typeError }).transform((s, ctx) => {
  const m = /^([A-Za-z]+):(asc|desc)$/.exec(s);
  const field = m?.[1];
  if (m === null || !(TASK_SORT_FIELDS as readonly string[]).includes(field ?? '')) {
    ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
    return z.NEVER;
  }
  return { field: field as TaskSortField, direction: m[2] as 'asc' | 'desc' };
});
export type TaskSort = z.infer<typeof taskSortSchema>;

/** 担当者の絞り込みの値：利用者の ID、または `none`（未設定。RV3-006）。 */
export const ASSIGNEE_FILTER_NONE = 'none';
const assigneeFilterItem = z.union([
  uuidSchema,
  z.literal(ASSIGNEE_FILTER_NONE, { error: 'INVALID_FORMAT' }),
]);

/** 絞り込み（4つの API が同じ定義を使う。REQ-047）。すべて AND。担当者は複数（OR）・未設定を指定できる。 */
export const taskFilterShape = {
  projectId: repeatableQuery(uuidSchema, TASK_FILTER_MAX_PROJECTS).optional(),
  includeArchived: booleanQuery.optional().default(false),
  plannedAssigneeId: repeatableQuery(assigneeFilterItem, TASK_FILTER_MAX_PROJECTS).optional(),
  actualAssigneeId: repeatableQuery(assigneeFilterItem, TASK_FILTER_MAX_PROJECTS).optional(),
  mine: booleanQuery.optional().default(false),
  due: z.enum(['overdue', 'soon'], { error: 'INVALID_FORMAT' }).optional(),
  plannedEndFrom: dateOnlySchema.optional(),
  plannedEndTo: dateOnlySchema.optional(),
};

/** #33 GET /tasks のクエリ。 */
export const listTasksQuerySchema = z.strictObject({
  ...taskFilterShape,
  statusId: repeatableQuery(uuidSchema, 10).optional(),
  sort: taskSortSchema.optional(),
  ...pageQuerySchemaParts({ defaultLimit: TASK_LIST_LIMIT.default, maxLimit: TASK_LIST_LIMIT.max }),
});
export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;

/** #41 GET /views/kanban のクエリ。statusId・sort・limit・offset は使わない（未知の項目として拒否）。 */
export const kanbanQuerySchema = z.strictObject({ ...taskFilterShape });
export type KanbanQuery = z.infer<typeof kanbanQuerySchema>;

// ---- 業務規則（データ編 2.12 (2)(3)） ----

/** 小数2桁の文字列を、100倍の整数（厳密）にする。入力は hoursSchema の出力（`8.00`）。 */
function toHundredths(v: string): bigint {
  const [int = '0', frac = ''] = v.split('.');
  return BigInt(int) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
}

/**
 * 予実差異＝実工数 − 予定工数（保存しない。どちらかが null なら null）。10進の厳密な演算（整数の100倍で計算し、
 * 浮動小数点を使わない）。小数2桁の文字列で返し、符号の「＋」は付けない（`"-4.50"`・`"1.50"`・`"0.00"`）。
 */
export function hoursVariance(planned: string | null, actual: string | null): string | null {
  if (planned === null || actual === null) return null;
  const diff = toHundredths(actual) - toHundredths(planned);
  const abs = diff < 0n ? -diff : diff;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return diff < 0n ? `-${text}` : text;
}

/** `yyyy-mm-dd` に日数を足す（暦の計算。端末のタイムゾーンに依存しない）。 */
export function addDaysToDateOnly(value: string, days: number): string {
  const [y = 0, m = 1, d = 1] = value.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return [
    String(t.getUTCFullYear()).padStart(4, '0'),
    String(t.getUTCMonth() + 1).padStart(2, '0'),
    String(t.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

export type DueState = 'overdue' | 'soon' | null;

/**
 * 期限の判定（データ編 2.12 (3)。画面・サーバーの SQL と同じ式）。`today` はサーバーが返す日本時間の日付。
 *  - 期限切れ：予定終了日 < today かつ完了扱いでない
 *  - 期限間近：today ≤ 予定終了日 ≤ today + N日 かつ完了扱いでない
 */
export function dueState(p: {
  plannedEndDate: string | null;
  isDone: boolean;
  today: string;
  dueSoonDays: number;
}): DueState {
  if (p.plannedEndDate === null || p.isDone) return null;
  if (p.plannedEndDate < p.today) return 'overdue';
  if (p.plannedEndDate <= addDaysToDateOnly(p.today, p.dueSoonDays)) return 'soon';
  return null;
}

// ---- レスポンス ----

export const statusRefSchema = z.object({ id: z.string(), name: z.string(), isDone: z.boolean() });
export type StatusRef = z.infer<typeof statusRefSchema>;

/** API 2.2 の TaskListItem（一覧。memo・createdBy・createdAt は含まない）。`no` は一覧の結果の1からの連番。 */
const taskCoreShape = {
  id: z.string(),
  project: z.object({
    id: z.string(),
    name: z.string(),
    isArchived: z.boolean(),
    category: categoryRefSchema,
  }),
  process: z.object({ id: z.string(), name: z.string() }).nullable(),
  name: z.string(),
  status: statusRefSchema,
  plannedStartDate: z.string().nullable(),
  plannedEndDate: z.string().nullable(),
  plannedHours: z.string().nullable(),
  actualHours: z.string().nullable(),
  hoursVariance: z.string().nullable(),
  plannedAssignee: userRefSchema.nullable(),
  actualAssignee: userRefSchema.nullable(),
  actualStartAt: z.string().nullable(),
  actualEndAt: z.string().nullable(),
  progress: z.number().int(),
  lastUpdatedBy: userRefSchema,
  updatedAt: z.string(),
  version: z.number().int(),
};

export const taskListItemSchema = z.object({ ...taskCoreShape, no: z.number().int() });
export type TaskListItem = z.infer<typeof taskListItemSchema>;

/** API 2.2 の Task（詳細・登録・編集・移動の応答。no はない。memo・createdBy・createdAt を含む）。 */
export const taskSchema = z.object({
  ...taskCoreShape,
  memo: z.string().nullable(),
  createdBy: userRefSchema,
  createdAt: z.string(),
});
export type Task = z.infer<typeof taskSchema>;

/** #33 の応答。 */
export const taskListResponseSchema = z.object({
  items: z.array(taskListItemSchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
  cursor: z.number().int(),
  today: z.string(),
  dueSoonDays: z.number().int(),
});
export type TaskListResponse = z.infer<typeof taskListResponseSchema>;

/** #41 のカード（REQ-030 の10項目＋id・version）。 */
export const kanbanCardSchema = z.object({
  id: z.string(),
  version: z.number().int(),
  project: z.object({ id: z.string(), name: z.string(), isArchived: z.boolean() }),
  category: categoryRefSchema,
  name: z.string(),
  plannedEndDate: z.string().nullable(),
  plannedAssignee: userRefSchema.nullable(),
  actualAssignee: userRefSchema.nullable(),
  plannedHours: z.string().nullable(),
  actualHours: z.string().nullable(),
  hoursVariance: z.string().nullable(),
  progress: z.number().int(),
});
export type KanbanCard = z.infer<typeof kanbanCardSchema>;

export const kanbanColumnSchema = z.object({
  status: statusRefSchema.extend({ sortOrder: z.number().int() }),
  count: z.number().int(),
  cards: z.array(kanbanCardSchema),
});
export type KanbanColumn = z.infer<typeof kanbanColumnSchema>;

export const kanbanResponseSchema = z.object({
  cursor: z.number().int(),
  today: z.string(),
  dueSoonDays: z.number().int(),
  columns: z.array(kanbanColumnSchema),
});
export type KanbanResponse = z.infer<typeof kanbanResponseSchema>;
