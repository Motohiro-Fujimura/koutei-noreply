/**
 * 変更履歴の参照 API（DES-060。API 4.6 #39・#40）。
 *  - #39 タスクの履歴：メンバー（管理者は全部）。**削除済みのタスクは 404**（存在を伏せる。削除済みを含む履歴は #40）。
 *  - #40 プロジェクトの履歴：管理者だけ。削除済みタスクの登録・変更・削除を含む（REQ-046）。
 *  - 新しい順（`occurred_at` 降順、`id` 降順）。値の表記は履歴に保存した時点のもの。担当者の項目だけは保存した
 *    利用者 ID を表示名に変換して返す（匿名化を全画面に反映するため。データ編 2.10）。
 *  - 件数と行は同じ時点の読み取り専用トランザクションで読む。
 */
import type { FastifyInstance } from 'fastify';
import {
  addDaysToDateOnly,
  isUuid,
  projectHistoryQuerySchema,
  taskHistoryQuerySchema,
  toJstIso,
  type HistoryEntry,
  type HistoryResponse,
} from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import type { Db } from '../auth/sessions.js';
import { authOf, uuidParam } from './support.js';
import { isAdmin, readSnapshot } from './view-common.js';

const HISTORY_SELECT = {
  id: true,
  batchId: true,
  entityType: true,
  entityId: true,
  operation: true,
  fieldName: true,
  oldValue: true,
  newValue: true,
  occurredAt: true,
  importId: true,
  actor: { select: { id: true, displayName: true } },
} as const satisfies Prisma.ChangeHistorySelect;

type HistoryRow = Prisma.ChangeHistoryGetPayload<{ select: typeof HISTORY_SELECT }>;

/** 値が利用者 ID として保存されている項目（データ編 2.10）。 */
const ASSIGNEE_FIELDS: readonly string[] = ['plannedAssignee', 'actualAssignee'];

/** 履歴の行を API の形にする。対象の現在の名前・担当者の表示名は、まとめて引く（1回ずつ）。 */
async function toEntries(db: Db, rows: readonly HistoryRow[]): Promise<HistoryEntry[]> {
  const taskIds = new Set<string>();
  const processIds = new Set<string>();
  const userIds = new Set<string>();
  for (const r of rows) {
    (r.entityType === 'task' ? taskIds : processIds).add(r.entityId);
    if (r.fieldName !== null && ASSIGNEE_FIELDS.includes(r.fieldName)) {
      for (const v of [r.oldValue, r.newValue]) if (v !== null && isUuid(v)) userIds.add(v);
    }
  }
  const [tasks, processes, users] = await Promise.all([
    // 削除済み（論理削除）の名前も保持している。
    db.task.findMany({ where: { id: { in: [...taskIds] } }, select: { id: true, name: true } }),
    db.process.findMany({
      where: { id: { in: [...processIds] } },
      select: { id: true, name: true },
    }),
    db.user.findMany({
      where: { id: { in: [...userIds] } },
      select: { id: true, displayName: true },
    }),
  ]);
  const taskName = new Map(tasks.map((t) => [t.id, t.name]));
  const processName = new Map(processes.map((p) => [p.id, p.name]));
  const userName = new Map(users.map((u) => [u.id, u.displayName]));
  const assignee = (v: string | null): string | null =>
    v === null ? null : (userName.get(v) ?? null);

  return rows.map((r) => {
    const isAssignee = r.fieldName !== null && ASSIGNEE_FIELDS.includes(r.fieldName);
    const names = r.entityType === 'task' ? taskName : processName;
    return {
      id: Number(r.id),
      batchId: r.batchId,
      occurredAt: toJstIso(r.occurredAt),
      actor: r.actor,
      operation: r.operation,
      // 名前は現在の名前。引けなければ、その行に残っている名前（登録・削除の行）で補う。
      entity: {
        type: r.entityType,
        id: r.entityId,
        name: names.get(r.entityId) ?? r.newValue ?? r.oldValue ?? '',
      },
      field: r.fieldName,
      oldValue: isAssignee ? assignee(r.oldValue) : r.oldValue,
      newValue: isAssignee ? assignee(r.newValue) : r.newValue,
      importId: r.importId,
    };
  });
}

async function readPage(
  db: Db,
  where: Prisma.ChangeHistoryWhereInput,
  page: { limit: number; offset: number },
): Promise<HistoryResponse> {
  const total = await db.changeHistory.count({ where });
  const rows = await db.changeHistory.findMany({
    where,
    select: HISTORY_SELECT,
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    take: page.limit,
    skip: page.offset,
  });
  return { items: await toEntries(db, rows), total, limit: page.limit, offset: page.offset };
}

/** 日本時間の日付の始まり。 */
const startOfJstDay = (date: string): Date => new Date(`${date}T00:00:00+09:00`);

export function registerHistoryRoutes(app: FastifyInstance, s: AuthServices): void {
  const { prisma } = s;

  // ---------- #39 GET /tasks/{id}/history ----------
  app.get('/tasks/:id/history', { config: { policy: policyFor(39) } }, async (req) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    // 参照できない・存在しない・削除済みは同じ 404（API 2.8 の順序：対象の確認 → 入力の検査）。
    const task = await prisma.task.findFirst({
      where: {
        id,
        deletedAt: null,
        ...(isAdmin(auth)
          ? {}
          : { project: { members: { some: { userId: auth.user.id, deletedAt: null } } } }),
      },
      select: { id: true },
    });
    if (task === null) throw new AppError('NOT_FOUND');
    const page = parseInput(taskHistoryQuerySchema, req.query ?? {});
    return readSnapshot(prisma, (tx) => readPage(tx, { entityType: 'task', entityId: id }, page));
  });

  // ---------- #40 GET /projects/{id}/history ----------
  app.get('/projects/:id/history', { config: { policy: policyFor(40) } }, async (req) => {
    authOf(req); // 管理者だけ（権限表）。管理者は全プロジェクトを参照できる。
    const projectId = uuidParam(req, 'id');
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true },
    });
    if (project === null) throw new AppError('NOT_FOUND');
    const q = parseInput(projectHistoryQuerySchema, req.query ?? {});
    const where: Prisma.ChangeHistoryWhereInput = {
      projectId,
      ...(q.entityType === undefined ? {} : { entityType: q.entityType }),
      ...(q.taskId === undefined ? {} : { entityId: q.taskId }),
      ...(q.operation === undefined ? {} : { operation: q.operation }),
      ...(q.from === undefined && q.to === undefined
        ? {}
        : {
            occurredAt: {
              ...(q.from === undefined ? {} : { gte: startOfJstDay(q.from) }),
              // `to` の日の終わりまで含める（翌日の始まりより前）。
              ...(q.to === undefined ? {} : { lt: startOfJstDay(addDaysToDateOnly(q.to, 1)) }),
            },
          }),
    };
    return readSnapshot(prisma, (tx) => readPage(tx, where, q));
  });
}
