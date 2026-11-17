/**
 * CSV 出力（API 4.9 #58 `GET /tasks/export`。DES-062・064）。
 *  - 絞り込み・並びは一覧（#33）と同じ `taskFilterShape`・`buildTaskQuery`（REQ-047：行数と順序が一覧と一致）。
 *    `limit`・`offset`・未知のクエリは 400 UNKNOWN_FIELD。
 *  - 権限の範囲は `buildTaskQuery` が付ける（管理者以外はメンバーのプロジェクトだけ。メンバーでない `projectId` は 404）。
 *  - 文字列の列の無害化（CSV インジェクション対策 E）は共有の `csvDataLine` の 1 か所だけで行う（SEC-022）。
 *  - 出力の事実（行数・条件の要約）を監査ログ `csv.export` に残す。件数の上限は設けない（前提規模 20,000 件）。
 *    記録に失敗したら出力もしない（持ち出しの記録のない出力を作らない）。
 *  - 一覧と同じ時点の読み取り（REPEATABLE READ）で、ID を先に全件取り、行は 2,000 件ずつ読んで文字列にする。
 *    本文は読み終えてから 1 回で返す（記録の失敗・読み取りの失敗を、途中まで送ったあとの切れた CSV にしないため。B-97）。
 *    メモリは、2,000 件ごとに Buffer にして持ち、最後に 1 回だけ連結する（文字列の `join` と `Buffer.from` で
 *    二重に持たない。SEC-098 ④）。
 *  - 同じ利用者の出力は同時に 1 本（2 本目は 429 RATE_LIMITED。メモリと DB の接続を使い切られないため。SEC-098 ①・RV5-011）。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CSV_BOM,
  csvDataLine,
  csvExportFileName,
  csvHeaderLine,
  exportTasksQuerySchema,
  hoursVariance,
  type ExportTasksQuery,
  toDateOnly,
  toJstIso,
  todayInJst,
} from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { auditContextOf, writeAudit, type AuditContext } from '../auth/audit.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import type { AuthContext } from '../auth/sessions.js';
import { authOf } from './support.js';
import { buildTaskQuery, selectAllTaskIds } from './task-query.js';
import {
  assertProjectsAccessible,
  ID_CHUNK,
  readDueSoonDays,
  readSnapshot,
} from './view-common.js';

const USER_NAME = { select: { displayName: true } } as const;

/** 出力に使う列だけを読む（API 5.1 の 20 列）。 */
const EXPORT_SELECT = {
  id: true,
  name: true,
  plannedStartDate: true,
  plannedEndDate: true,
  plannedHours: true,
  actualHours: true,
  actualStartAt: true,
  actualEndAt: true,
  progress: true,
  memo: true,
  updatedAt: true,
  project: { select: { name: true, category: { select: { name: true } } } },
  process: { select: { name: true } },
  status: { select: { name: true } },
  plannedAssignee: USER_NAME,
  actualAssignee: USER_NAME,
  updatedBy: USER_NAME,
} as const satisfies Prisma.TaskSelect;

type ExportRow = Prisma.TaskGetPayload<{ select: typeof EXPORT_SELECT }>;

const dateOrEmpty = (d: Date | null): string => (d === null ? '' : toDateOnly(d));
/** `yyyy-mm-dd hh:mm`（日本時間）。 */
const dateTimeOrEmpty = (d: Date | null): string =>
  d === null ? '' : toJstIso(d).slice(0, 16).replace('T', ' ');
const hoursOrEmpty = (d: { toFixed: (n: number) => string } | null): string =>
  d === null ? '' : d.toFixed(2);

/** 1 行分の値（列のキーごとの文字列）。型付きの列は型から作った固定の形式、文字列の列は保存値のまま（E は csvDataLine）。 */
export function exportLine(row: ExportRow, no: number): string {
  const planned = hoursOrEmpty(row.plannedHours);
  const actual = hoursOrEmpty(row.actualHours);
  return csvDataLine({
    no: String(no),
    category: row.project.category.name,
    project: row.project.name,
    task: row.name,
    status: row.status.name,
    plannedEndDate: dateOrEmpty(row.plannedEndDate),
    plannedHours: planned,
    plannedAssignee: row.plannedAssignee?.displayName ?? '',
    actualAssignee: row.actualAssignee?.displayName ?? '',
    actualStartAt: dateTimeOrEmpty(row.actualStartAt),
    actualEndAt: dateTimeOrEmpty(row.actualEndAt),
    actualHours: actual,
    hoursVariance:
      hoursVariance(planned === '' ? null : planned, actual === '' ? null : actual) ?? '',
    process: row.process?.name ?? '',
    plannedStartDate: dateOrEmpty(row.plannedStartDate),
    progress: String(row.progress),
    memo: row.memo ?? '',
    taskId: row.id,
    lastUpdatedBy: row.updatedBy.displayName,
    updatedAt: dateTimeOrEmpty(row.updatedAt),
  });
}

export function registerCsvExportRoutes(app: FastifyInstance, s: AuthServices): void {
  const { config, prisma } = s;
  const auditCtx = (req: FastifyRequest): AuditContext => auditContextOf(req, config.auditLogIp);
  /** 出力の最中の利用者（同じ利用者の出力を同時に 1 本に絞る）。 */
  const exporting = new Set<string>();

  // ---------- #58 GET /tasks/export ----------
  app.get('/tasks/export', { config: { policy: policyFor(58) } }, async (req, reply) => {
    const auth = authOf(req);
    const { sort, ...filter } = parseInput(exportTasksQuerySchema, req.query ?? {});
    await assertProjectsAccessible(prisma, auth, filter.projectId);
    if (exporting.has(auth.user.id)) throw new AppError('RATE_LIMITED', { retryAfterSeconds: 1 });
    exporting.add(auth.user.id);
    try {
      return await exportCsv(req, reply, auth, filter, sort);
    } finally {
      exporting.delete(auth.user.id);
    }
  });

  async function exportCsv(
    req: FastifyRequest,
    reply: FastifyReply,
    auth: AuthContext,
    filter: Omit<ExportTasksQuery, 'sort'>,
    sort: ExportTasksQuery['sort'],
  ): Promise<FastifyReply> {
    const now = s.now();
    const today = todayInJst(now);
    const dueSoonDays = await readDueSoonDays(prisma);
    const query = buildTaskQuery({
      filter,
      sort,
      viewer: { id: auth.user.id, role: auth.user.role },
      today,
      dueSoonDays,
    });

    const chunks: Buffer[] = [Buffer.from(CSV_BOM + csvHeaderLine(), 'utf8')];
    let count = 0;
    await readSnapshot(prisma, async (tx) => {
      const ids = await selectAllTaskIds(tx, query);
      for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const slice = ids.slice(i, i + ID_CHUNK);
        const found = await tx.task.findMany({
          where: { id: { in: slice } },
          select: EXPORT_SELECT,
        });
        const byId = new Map(found.map((r) => [r.id, r] as const));
        let part = '';
        for (const id of slice) {
          const row = byId.get(id);
          if (row === undefined) continue; // 読む間に削除された行は出さない（同じ時点の読み取りなので通常は起きない）
          count += 1;
          part += exportLine(row, count);
        }
        chunks.push(Buffer.from(part, 'utf8'));
      }
    });

    // 出力の事実を記録する（持ち出しの把握。データ編 2.11）。条件は ID と指定値だけ（個人名・本文は入れない）。
    await writeAudit(prisma, auditCtx(req), {
      action: 'csv.export',
      result: 'success',
      actorUserId: auth.user.id,
      detail: { rowCount: count, filter: { ...filter, sort: sort ?? null } },
    });

    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${csvExportFileName(now)}"`)
      .header('cache-control', 'no-store')
      .send(Buffer.concat(chunks));
  }
}
