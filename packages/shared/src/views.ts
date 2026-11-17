/**
 * ガント・ダッシュボード・変更履歴・変更確認（`/sync`）の入出力のスキーマ（API 4.5〜4.6・4.8。DES-058・060・061）。
 * 画面とサーバーで共有する。一覧・かんばんは tasks.ts（同じ絞り込みの定義を使う）。
 */
import { z } from 'zod';
import type { FieldErrorCode } from './errors.js';
import { HISTORY_ENTITY_TYPES, HISTORY_OPERATIONS } from './constants.js';
import { categoryRefSchema, userRefSchema } from './projects.js';
import { dateOnlySchema, pageQuerySchemaParts, uuidSchema } from './schemas.js';
import {
  repeatableQuery,
  statusRefSchema,
  TASK_FILTER_MAX_PROJECTS,
  taskFilterShape,
} from './tasks.js';

const typeError = (iss: { input?: unknown }): FieldErrorCode =>
  iss.input === undefined ? 'REQUIRED' : 'INVALID_TYPE';

// ---- #42 ガント ----

/** 共通の絞り込み（API 4.5）。`sort`・`limit`・`offset` は受け付けない（未知の項目として拒否）。 */
export const ganttQuerySchema = z.strictObject({
  ...taskFilterShape,
  statusId: repeatableQuery(uuidSchema, 10).optional(),
});
export type GanttQuery = z.infer<typeof ganttQuerySchema>;

export const ganttItemSchema = z.object({
  id: z.string(),
  version: z.number().int(),
  projectId: z.string(),
  projectName: z.string(),
  /** アーカイブ中のプロジェクトの棒は閲覧だけ（画面が動かせないようにする。RV4-007。キーの追加で互換あり）。 */
  projectIsArchived: z.boolean(),
  /**
   * 応答の中だけの登録順の順位（0 始まり。tasks.seq の昇順に採番）。「日付未設定」欄の並び（プロジェクト → 工程 → order）に
   * 画面が使う。全体共通の連番 seq は返さない（見えない範囲のタスクの件数が推測されるため。SEC-095）。
   */
  order: z.number().int().min(0),
  processId: z.string().nullable(),
  name: z.string(),
  plannedStartDate: z.string().nullable(),
  plannedEndDate: z.string().nullable(),
  status: statusRefSchema,
  progress: z.number().int(),
  plannedAssignee: userRefSchema.nullable(),
});
export type GanttItem = z.infer<typeof ganttItemSchema>;

export const ganttResponseSchema = z.object({
  cursor: z.number().int(),
  today: z.string(),
  dueSoonDays: z.number().int(),
  processes: z.array(
    z.object({
      id: z.string(),
      projectId: z.string(),
      name: z.string(),
      sortOrder: z.number().int(),
    }),
  ),
  items: z.array(ganttItemSchema),
});
export type GanttResponse = z.infer<typeof ganttResponseSchema>;

// ---- #43 ダッシュボード ----

/** 共通の絞り込みのうち `projectId`（繰り返し可）と `mine` だけ（D-07）。ほかは 400。 */
export const dashboardQuerySchema = z.strictObject({
  projectId: taskFilterShape.projectId,
  mine: taskFilterShape.mine,
});
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

export const dashboardTaskSchema = z.object({
  id: z.string(),
  project: z.object({ id: z.string(), name: z.string() }),
  name: z.string(),
  plannedEndDate: z.string().nullable(),
  status: statusRefSchema,
  plannedAssignee: userRefSchema.nullable(),
  actualAssignee: userRefSchema.nullable(),
});
export type DashboardTask = z.infer<typeof dashboardTaskSchema>;

const dashboardTaskListSchema = z.object({
  count: z.number().int(),
  items: z.array(dashboardTaskSchema),
});

export const dashboardProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: categoryRefSchema,
  taskCount: z.number().int(),
  progressPercent: z.number().int().nullable(),
  overdueCount: z.number().int(),
  statusCounts: z.array(
    z.object({ statusId: z.string(), statusName: z.string(), count: z.number().int() }),
  ),
});
export type DashboardProject = z.infer<typeof dashboardProjectSchema>;

/** 管理者の応答だけに含める、直近7日のセキュリティのお知らせ（SEC-001。監査ログから作る）。 */
export const SECURITY_EVENT_KINDS = [
  'admin_created',
  'admin_promoted',
  'mfa_enrolled',
  'mfa_reset',
  'admin_password_reset',
  'admin_deactivated',
  'admin_reactivated',
] as const;
export type SecurityEventKind = (typeof SECURITY_EVENT_KINDS)[number];

export const securityEventSchema = z.object({
  kind: z.enum(SECURITY_EVENT_KINDS),
  targetUser: userRefSchema,
  actor: userRefSchema.nullable(),
  occurredAt: z.string(),
});
export type SecurityEvent = z.infer<typeof securityEventSchema>;

export const dashboardResponseSchema = z.object({
  cursor: z.number().int(),
  today: z.string(),
  dueSoonDays: z.number().int(),
  overdue: dashboardTaskListSchema,
  dueSoon: dashboardTaskListSchema,
  projects: z.array(dashboardProjectSchema),
  securityEvents: z.array(securityEventSchema).optional(),
});
export type DashboardResponse = z.infer<typeof dashboardResponseSchema>;

// ---- #39・#40 変更履歴 ----

export const HISTORY_LIMIT = { default: 50, max: 200 } as const;

/** #39 のクエリ。 */
export const taskHistoryQuerySchema = z.strictObject({
  ...pageQuerySchemaParts({ defaultLimit: HISTORY_LIMIT.default, maxLimit: HISTORY_LIMIT.max }),
});

/** #40 のクエリ。`from`・`to` は日本時間の日付（両端を含む）。 */
export const projectHistoryQuerySchema = z
  .strictObject({
    ...pageQuerySchemaParts({ defaultLimit: HISTORY_LIMIT.default, maxLimit: HISTORY_LIMIT.max }),
    entityType: z.enum(HISTORY_ENTITY_TYPES, { error: 'INVALID_FORMAT' }).optional(),
    taskId: uuidSchema.optional(),
    /** 操作者で絞る（RV5-002・W5-16）。 */
    actorId: uuidSchema.optional(),
    operation: z.enum(HISTORY_OPERATIONS, { error: 'INVALID_FORMAT' }).optional(),
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.from !== undefined && v.to !== undefined && v.to < v.from) {
      ctx.addIssue({ code: 'custom', message: 'DATE_ORDER', path: ['to'], input: undefined });
    }
  });
export type ProjectHistoryQuery = z.infer<typeof projectHistoryQuerySchema>;

export const historyEntrySchema = z.object({
  id: z.number().int(),
  batchId: z.string(),
  occurredAt: z.string(),
  actor: userRefSchema,
  operation: z.enum(HISTORY_OPERATIONS),
  entity: z.object({
    type: z.enum(HISTORY_ENTITY_TYPES),
    id: z.string(),
    name: z.string(),
    /** その対象が今、削除済み（論理削除）か。履歴から消えた対象も削除済みとして扱う。 */
    isDeleted: z.boolean(),
  }),
  field: z.string().nullable(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  importId: z.string().nullable(),
  /**
   * CSV 取り込みで作られた行のとき、その取り込みで **この行のプロジェクトに** 登録したタスクの総数（読み込んだページによらない）。
   * 取り込みでない行は null。#39（タスクの履歴）では常に null（SEC-105）。
   */
  importTaskCount: z.number().int().nullable(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const historyResponseSchema = z.object({
  items: z.array(historyEntrySchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type HistoryResponse = z.infer<typeof historyResponseSchema>;

// ---- #57 変更確認 ----

/** `GET /sync` で、全体に関わる変更の名前（API 4.8 の `global`）。 */
export const SYNC_GLOBAL_KEYS = ['statuses', 'categories', 'settings', 'notices', 'users'] as const;
export type SyncGlobalKey = (typeof SYNC_GLOBAL_KEYS)[number];

/** 変更が多いとき（tasks.overflow）の閾値：これを超えると ID を返さず、画面に全部を取り直させる。 */
export const SYNC_TASK_OVERFLOW = 500;

/** `since` は 0 以上の整数（10進、15桁まで）。負・小数・文字は 400。 */
export const syncQuerySchema = z.strictObject({
  since: z
    .string({ error: typeError })
    .regex(/^\d{1,15}$/, { error: 'INVALID_FORMAT' })
    .transform(Number),
  projectId: repeatableQuery(uuidSchema, TASK_FILTER_MAX_PROJECTS).optional(),
});
export type SyncQuery = z.infer<typeof syncQuerySchema>;

export const syncResponseSchema = z.object({
  cursor: z.number().int(),
  reset: z.boolean(),
  today: z.string(),
  buildId: z.string(),
  sessionIdleExpiresAt: z.string(),
  changes: z.object({
    tasks: z.object({
      changed: z.array(z.string()),
      deleted: z.array(z.string()),
      overflow: z.boolean(),
    }),
    processes: z.object({ changed: z.array(z.string()), deleted: z.array(z.string()) }),
    projects: z.object({ changed: z.array(z.string()) }),
    members: z.object({ changedProjectIds: z.array(z.string()), mine: z.boolean() }),
    global: z.array(z.enum(SYNC_GLOBAL_KEYS)),
  }),
});
export type SyncResponse = z.infer<typeof syncResponseSchema>;
