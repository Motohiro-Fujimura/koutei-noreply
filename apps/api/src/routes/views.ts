/**
 * ガント・ダッシュボード API（DES-058。API 4.5 #42・#43）。
 *  - 権限の範囲は一覧・かんばんと同じ `buildTaskQuery` で付ける（管理者以外は有効なメンバーのプロジェクトだけ。
 *    メンバーでない `projectId` は 404。論理削除済みのタスクは含めない）。
 *  - 読み取りは同じ時点の読み取り専用トランザクション（`readSnapshot`）で行い、変更番号（cursor）も最初に読む。
 *  - ダッシュボードの集計は SQL（NFR-001）。アーカイブ中のプロジェクトは常に除く（REQ-008）。
 *  - `securityEvents`（SEC-001）は管理者の応答だけに含める。
 */
import type { FastifyInstance } from 'fastify';
import {
  dashboardQuerySchema,
  ganttQuerySchema,
  SECURITY_EVENT_KINDS,
  toDateOnly,
  toJstIso,
  todayInJst,
  type DashboardProject,
  type DashboardResponse,
  type DashboardTask,
  type GanttResponse,
  type SecurityEvent,
  type SecurityEventKind,
} from '@app/shared';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import { readCursor, type Db } from '../auth/sessions.js';
import { authOf, compareJa } from './support.js';
import {
  aggregateByProjectStatus,
  buildTaskQuery,
  selectAllTaskIds,
  selectGanttTaskIds,
  type TaskFilter,
} from './task-query.js';
import {
  assertProjectsAccessible,
  isAdmin,
  loadInOrder,
  readDueSoonDays,
  readSnapshot,
} from './view-common.js';

const USER_REF = { select: { id: true, displayName: true } } as const;

/** ガントの棒の描画に必要な項目だけ（API 4.5 #42）。 */
const GANTT_SELECT = {
  id: true,
  seq: true,
  version: true,
  projectId: true,
  processId: true,
  name: true,
  plannedStartDate: true,
  plannedEndDate: true,
  progress: true,
  project: { select: { name: true, isArchived: true } },
  status: { select: { id: true, name: true, isDone: true } },
  plannedAssignee: USER_REF,
} as const satisfies Prisma.TaskSelect;

/** ダッシュボードの期限切れ・期限間近の行（API 4.5 #43）。 */
const DASHBOARD_SELECT = {
  id: true,
  name: true,
  plannedEndDate: true,
  project: { select: { id: true, name: true } },
  status: { select: { id: true, name: true, isDone: true } },
  plannedAssignee: USER_REF,
  actualAssignee: USER_REF,
} as const satisfies Prisma.TaskSelect;

/** セキュリティのお知らせの対象期間（直近7日）と、念のための取得上限。 */
const SECURITY_EVENT_DAYS = 7;
const SECURITY_EVENT_MAX = 500;

const dateOrNull = (d: Date | null): string | null => (d === null ? null : toDateOnly(d));

/** 進捗率の単純平均（整数に四捨五入。.5 は切り上げ）。整数だけで計算し、浮動小数点を使わない。 */
export function averagePercent(sum: number, count: number): number | null {
  if (count === 0) return null;
  return Math.floor((2 * sum + count) / (2 * count));
}

export function registerViewRoutes(app: FastifyInstance, s: AuthServices): void {
  const { prisma } = s;

  // ---------- #42 GET /views/gantt ----------
  app.get(
    '/views/gantt',
    { config: { policy: policyFor(42) } },
    async (req): Promise<GanttResponse> => {
      const auth = authOf(req);
      const filter = parseInput(ganttQuerySchema, req.query ?? {});
      await assertProjectsAccessible(prisma, auth, filter.projectId);
      const today = todayInJst(s.now());
      const dueSoonDays = await readDueSoonDays(prisma);
      const query = buildTaskQuery({
        filter,
        viewer: { id: auth.user.id, role: auth.user.role },
        today,
        dueSoonDays,
      });
      const { cursor, rows, processes } = await readSnapshot(prisma, async (tx) => {
        const cursor = await readCursor(tx);
        const ids = await selectGanttTaskIds(tx, query);
        const rows = await loadInOrder(ids, (chunk) =>
          tx.task.findMany({ where: { id: { in: chunk } }, select: GANTT_SELECT }),
        );
        // 工程は、表に出るタスクのあるプロジェクトのものだけ（範囲外のプロジェクトの工程は読まない）。
        const projectIds = [...new Set(rows.map((r) => r.projectId))];
        const processes = await tx.process.findMany({
          where: { projectId: { in: projectIds }, deletedAt: null },
          select: { id: true, projectId: true, name: true, sortOrder: true },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        });
        return { cursor, rows, processes };
      });
      // 応答の中だけの順位（SEC-095）：seq の昇順に 0 から振る。seq 自体は応答に含めない（全体共通の連番は、
      // 見えない範囲のタスクの件数の手がかりになる）。seq は bigint で、比較だけに使う。
      const orderOf = new Map<string, number>(
        [...rows]
          .sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0))
          .map((r, i) => [r.id, i] as const),
      );
      // プロジェクトの並び（タスクの並びの出現順）→ 工程の並び順
      const projectOrder = new Map<string, number>();
      for (const r of rows)
        if (!projectOrder.has(r.projectId)) projectOrder.set(r.projectId, projectOrder.size);
      processes.sort(
        (a, b) =>
          (projectOrder.get(a.projectId) ?? 0) - (projectOrder.get(b.projectId) ?? 0) ||
          a.sortOrder - b.sortOrder ||
          a.id.localeCompare(b.id),
      );
      return {
        cursor,
        today,
        dueSoonDays,
        processes,
        items: rows.map((r) => ({
          id: r.id,
          version: r.version,
          projectId: r.projectId,
          projectName: r.project.name,
          projectIsArchived: r.project.isArchived,
          order: orderOf.get(r.id) ?? 0,
          processId: r.processId,
          name: r.name,
          plannedStartDate: dateOrNull(r.plannedStartDate),
          plannedEndDate: dateOrNull(r.plannedEndDate),
          status: r.status,
          progress: r.progress,
          plannedAssignee: r.plannedAssignee,
        })),
      };
    },
  );

  // ---------- #43 GET /views/dashboard ----------
  const toDashboardTask = (r: {
    id: string;
    name: string;
    plannedEndDate: Date | null;
    project: { id: string; name: string };
    status: { id: string; name: string; isDone: boolean };
    plannedAssignee: { id: string; displayName: string } | null;
    actualAssignee: { id: string; displayName: string } | null;
  }): DashboardTask => ({
    id: r.id,
    project: r.project,
    name: r.name,
    plannedEndDate: dateOrNull(r.plannedEndDate),
    status: r.status,
    plannedAssignee: r.plannedAssignee,
    actualAssignee: r.actualAssignee,
  });

  /** 直近7日の管理者向けのお知らせ（監査ログの `security.admin_event`。新しい順）。 */
  async function readSecurityEvents(db: Db, now: Date): Promise<SecurityEvent[]> {
    const since = new Date(now.getTime() - SECURITY_EVENT_DAYS * 86_400_000);
    const logs = await db.auditLog.findMany({
      where: { action: 'security.admin_event', result: 'success', occurredAt: { gte: since } },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: SECURITY_EVENT_MAX,
      select: { occurredAt: true, actorUserId: true, targetId: true, detail: true },
    });
    const userIds = new Set<string>();
    for (const l of logs) {
      if (l.actorUserId !== null) userIds.add(l.actorUserId);
      if (l.targetId !== null) userIds.add(l.targetId);
    }
    const users = await db.user.findMany({
      where: { id: { in: [...userIds] } },
      select: { id: true, displayName: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    const kinds: readonly string[] = SECURITY_EVENT_KINDS;
    const events: SecurityEvent[] = [];
    for (const l of logs) {
      const detail = l.detail;
      const kind =
        typeof detail === 'object' && detail !== null && !Array.isArray(detail)
          ? detail['event']
          : undefined;
      const target = l.targetId === null ? undefined : byId.get(l.targetId);
      if (typeof kind !== 'string' || !kinds.includes(kind) || target === undefined) continue;
      events.push({
        kind: kind as SecurityEventKind,
        targetUser: target,
        actor: l.actorUserId === null ? null : (byId.get(l.actorUserId) ?? null),
        occurredAt: toJstIso(l.occurredAt),
      });
    }
    return events;
  }

  app.get(
    '/views/dashboard',
    { config: { policy: policyFor(43) } },
    async (req): Promise<DashboardResponse> => {
      const auth = authOf(req);
      const input = parseInput(dashboardQuerySchema, req.query ?? {});
      await assertProjectsAccessible(prisma, auth, input.projectId);
      const now = s.now();
      const today = todayInJst(now);
      const dueSoonDays = await readDueSoonDays(prisma);
      const viewer = { id: auth.user.id, role: auth.user.role };
      const base: TaskFilter = {
        projectId: input.projectId,
        includeArchived: false,
        mine: input.mine,
      };
      const common = { viewer, today, dueSoonDays, alwaysExcludeArchived: true };
      const all = buildTaskQuery({ filter: base, ...common });
      const sortByEnd = { field: 'plannedEndDate', direction: 'asc' } as const;
      const overdueQuery = buildTaskQuery({
        filter: { ...base, due: 'overdue' },
        sort: sortByEnd,
        ...common,
      });
      const soonQuery = buildTaskQuery({
        filter: { ...base, due: 'soon' },
        sort: sortByEnd,
        ...common,
      });

      const snap = await readSnapshot(prisma, async (tx) => {
        const cursor = await readCursor(tx);
        const statuses = await tx.status.findMany({
          where: { deletedAt: null },
          select: { id: true, name: true },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        });
        const load = async (ids: string[]) =>
          loadInOrder(ids, (chunk) =>
            tx.task.findMany({ where: { id: { in: chunk } }, select: DASHBOARD_SELECT }),
          );
        const overdue = await load(await selectAllTaskIds(tx, overdueQuery));
        const soon = await load(await selectAllTaskIds(tx, soonQuery));
        const stats = await aggregateByProjectStatus(tx, all);
        const projects = await tx.project.findMany({
          where: {
            isArchived: false,
            ...(input.projectId === undefined || input.projectId.length === 0
              ? {}
              : { id: { in: [...input.projectId] } }),
            ...(isAdmin(auth)
              ? {}
              : { members: { some: { userId: auth.user.id, deletedAt: null } } }),
          },
          select: { id: true, name: true, category: { select: { id: true, name: true } } },
        });
        const securityEvents = isAdmin(auth) ? await readSecurityEvents(tx, now) : null;
        return { cursor, statuses, overdue, soon, stats, projects, securityEvents };
      });

      const overdueByProject = new Map<string, number>();
      for (const r of snap.overdue) {
        overdueByProject.set(r.project.id, (overdueByProject.get(r.project.id) ?? 0) + 1);
      }
      const statsByProject = new Map<string, Map<string, number>>();
      const progressSum = new Map<string, number>();
      for (const st of snap.stats) {
        const m = statsByProject.get(st.projectId) ?? new Map<string, number>();
        m.set(st.statusId, st.count);
        statsByProject.set(st.projectId, m);
        progressSum.set(st.projectId, (progressSum.get(st.projectId) ?? 0) + st.progressSum);
      }
      const projects: DashboardProject[] = [...snap.projects]
        .sort((a, b) => compareJa(a.name, b.name) || a.id.localeCompare(b.id))
        .map((p) => {
          const counts = statsByProject.get(p.id) ?? new Map<string, number>();
          // 有効なすべての状態を設定順に（0件を含む）。合計＝taskCount になる。
          const statusCounts = snap.statuses.map((st) => ({
            statusId: st.id,
            statusName: st.name,
            count: counts.get(st.id) ?? 0,
          }));
          const taskCount = [...counts.values()].reduce((a, b) => a + b, 0);
          return {
            id: p.id,
            name: p.name,
            category: p.category,
            taskCount,
            progressPercent: averagePercent(progressSum.get(p.id) ?? 0, taskCount),
            overdueCount: overdueByProject.get(p.id) ?? 0,
            statusCounts,
          };
        });

      return {
        cursor: snap.cursor,
        today,
        dueSoonDays,
        overdue: { count: snap.overdue.length, items: snap.overdue.map(toDashboardTask) },
        dueSoon: { count: snap.soon.length, items: snap.soon.map(toDashboardTask) },
        projects,
        ...(snap.securityEvents === null ? {} : { securityEvents: snap.securityEvents }),
      };
    },
  );
}
