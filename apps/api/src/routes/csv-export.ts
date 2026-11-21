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
 *  - タスク全体でも同時 EXPORT_LIMITS.maxConcurrent 本まで（超えたら 429。1本のメモリが大きいため。SEC-098 ②）。
 *    枠は本文の作成の完了ではなく、送信の完了・接続の切断で空ける。送信が EXPORT_SEND_TIMEOUT_MS を超えたら接続を切る
 *    （受信を遅くして枠とメモリを占められないように。SEC-114。export-slots.ts）。
 *  - 利用者ごとに 1 分あたり EXPORT_LIMITS.perMinute 回まで（超えたら 429。SEC-098 ③・SEC-003）。
 *    数えるのは出力専用の limiter（ほかの回数制限と窓の Map を共有しない。メモリの上限による一括の破棄で、
 *    出力の回数が巻き込まれて消えないように。RV7-011 (a)）。固定窓なので、窓の境目をまたぐと最大で perMinute の約 2 倍が通る
 *    （RV7-011 (b)。暫定値の効き方の説明。値は stg で見直す）。
 *  - 直近 24 時間の回数・合計行数がしきい値以上なら、警報用のログ（csv_export_threshold）を出す。止めはしない
 *    （正当な大量出力を止めないため。通知は CloudWatch のメトリクスフィルター。SEC-006）。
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
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { logSecurityEvent } from '../auth/security-log.js';
import { createExportSlots } from './export-slots.js';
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
  /** 同時本数の枠（同じ利用者は 1 本、全体で maxConcurrent 本。送信の完了・切断・時間切れで空ける）。 */
  const slots = createExportSlots({ maxConcurrent: () => s.exportLimits.maxConcurrent });

  // ---------- #58 GET /tasks/export ----------
  app.get('/tasks/export', { config: { policy: policyFor(58) } }, async (req, reply) => {
    const auth = authOf(req);
    const { sort, ...filter } = parseInput(exportTasksQuerySchema, req.query ?? {});
    await assertProjectsAccessible(prisma, auth, filter.projectId);
    // 利用者ごとの1分あたりの回数（SEC-098 ③）。超えたら 429。同時1本の判定より先に数える。
    s.exportRateLimiter.hit(`export:${auth.user.id}`, s.exportLimits.perMinute);
    // 同じ利用者は同時1本。全体でも同時 maxConcurrent 本まで（メモリの使い切りを防ぐ。SEC-098 ②）。
    const slot = slots.acquire(auth.user.id);
    let handedOver = false;
    try {
      const sent = await exportCsv(req, reply, auth, filter, sort);
      // 本文を送り始めた。枠は送信の完了・切断・時間切れまで持つ（SEC-114）。
      slot.holdUntilSent(reply.raw);
      handedOver = true;
      return sent;
    } finally {
      if (!handedOver) slot.release();
    }
  });

  /**
   * 直近 24 時間の自分の出力（監査ログ csv.export）の回数と行数がしきい値以上なら、警報の元のログを出す（SEC-006）。
   * 監査ログから数えるので、ECS のタスクが複数でも合計になる。失敗しても出力は止めない（警告だけ）。
   */
  async function warnIfOverDailyThreshold(req: FastifyRequest, userId: string): Promise<void> {
    try {
      const rows = await prisma.$queryRaw<{ n: number; total_rows: bigint }[]>`
        SELECT count(*)::int AS n,
               COALESCE(sum((detail->>'rowCount')::bigint), 0)::bigint AS total_rows
        FROM audit_logs
        WHERE action = 'csv.export' AND result = 'success' AND actor_user_id = ${userId}::uuid
          AND occurred_at > now() - interval '24 hours'`;
      const n = Number(rows[0]?.n ?? 0);
      const totalRows = Number(rows[0]?.total_rows ?? 0);
      if (n >= s.exportLimits.dailyCountAlarm || totalRows >= s.exportLimits.dailyRowsAlarm) {
        logSecurityEvent(req.log, 'csv_export_threshold', {
          userId,
          exportsLast24h: n,
          rowsLast24h: totalRows,
        });
      }
    } catch (err) {
      req.log.warn({ err }, 'csv export threshold check failed');
    }
  }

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
    await warnIfOverDailyThreshold(req, auth.user.id);

    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${csvExportFileName(now)}"`)
      .header('cache-control', 'no-store')
      .send(Buffer.concat(chunks));
  }
}
