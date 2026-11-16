/**
 * 変更確認 API（DES-061。API 4.8 #57 `GET /sync?since=<cursor>`）。20秒ごとのポーリング。
 *  - **無操作60分の判定を延ばさない**（権限表の `activity: 'none'`。セッションの last_activity_at を更新しない）。
 *  - 読み取りは同じ時点の読み取り専用トランザクションで行い、cursor は最初に読む（データ編 2.7 (2)）。
 *    変更番号は `since < change_no <= cursor`。書き込みは直列化されているので、取りこぼしは起きない。
 *  - **範囲の外の行は、ID・件数のどちらにも出さない**（NFR-010）。管理者以外は有効なメンバーのプロジェクトの
 *    タスク・工程・プロジェクト・メンバーだけを数える。`tasks.overflow` の判定も、範囲の中の件数で行う。
 *    メンバーから外された場合は `members.mine = true` だけで伝える（除外前のタスクの個別の削除は返さない）。
 *  - cursor は全体の最新の変更番号（他の API の cursor と同じ。ID も行数も含まない単調増加の数）。
 */
import type { FastifyInstance } from 'fastify';
import {
  SYNC_GLOBAL_KEYS,
  SYNC_TASK_OVERFLOW,
  syncQuerySchema,
  toJstIso,
  todayInJst,
  type SyncGlobalKey,
  type SyncResponse,
} from '@app/shared';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import { idleExpiresAt, readCursor, type Db } from '../auth/sessions.js';
import { authOf } from './support.js';
import { assertProjectsAccessible, isAdmin, readSnapshot } from './view-common.js';

type Changes = SyncResponse['changes'];

const emptyChanges = (): Changes => ({
  tasks: { changed: [], deleted: [], overflow: false },
  processes: { changed: [], deleted: [] },
  projects: { changed: [] },
  members: { changedProjectIds: [], mine: false },
  global: [],
});

/** 全体に関わる表のうち、変更番号が範囲にあるものの名前（小さな表。変更番号の範囲で1文）。 */
async function changedGlobals(db: Db, since: number, cursor: number): Promise<SyncGlobalKey[]> {
  const rows = await db.$queryRaw<Record<SyncGlobalKey, boolean>[]>`
    SELECT
      EXISTS (SELECT 1 FROM statuses   WHERE change_no > ${since} AND change_no <= ${cursor}) AS statuses,
      EXISTS (SELECT 1 FROM categories WHERE change_no > ${since} AND change_no <= ${cursor}) AS categories,
      EXISTS (SELECT 1 FROM settings   WHERE change_no > ${since} AND change_no <= ${cursor}) AS settings,
      EXISTS (SELECT 1 FROM notices    WHERE change_no > ${since} AND change_no <= ${cursor}) AS notices,
      EXISTS (SELECT 1 FROM users      WHERE change_no > ${since} AND change_no <= ${cursor}) AS users`;
  const row = rows[0];
  return row === undefined ? [] : SYNC_GLOBAL_KEYS.filter((k) => row[k]);
}

export function registerSyncRoutes(app: FastifyInstance, s: AuthServices): void {
  const { prisma } = s;

  app.get('/sync', { config: { policy: policyFor(57) } }, async (req): Promise<SyncResponse> => {
    const auth = authOf(req);
    const q = parseInput(syncQuerySchema, req.query ?? {});
    await assertProjectsAccessible(prisma, auth, q.projectId); // メンバーでなければ 404
    const admin = isAdmin(auth);
    const me = auth.user.id;
    const projectFilter =
      q.projectId === undefined || q.projectId.length === 0 ? null : q.projectId;

    const base = {
      today: todayInJst(s.now()),
      buildId: s.config.buildId,
      // 読むだけで延ばさない。別のタブの操作も反映される（D-03）。
      sessionIdleExpiresAt: toJstIso(idleExpiresAt(auth.session, auth.state)),
    };

    return readSnapshot(prisma, async (tx): Promise<SyncResponse> => {
      const cursor = await readCursor(tx);
      // DB の復元などで巻き戻った。画面は全データを取り直す（範囲の外の情報は含まない）。
      if (q.since > cursor) return { ...base, cursor, reset: true, changes: emptyChanges() };

      const range = { gt: BigInt(q.since), lte: BigInt(cursor) };
      // 範囲：管理者は全部、ほかは有効なメンバーのプロジェクトだけ。
      const inScope = admin
        ? {}
        : { project: { members: { some: { userId: me, deletedAt: null } } } };
      const projectScope: Prisma.ProjectWhereInput = admin
        ? {}
        : { members: { some: { userId: me, deletedAt: null } } };
      const byProject = projectFilter === null ? {} : { projectId: { in: [...projectFilter] } };

      const taskRows = await tx.task.findMany({
        where: { changeNo: range, ...inScope, ...byProject },
        select: { id: true, deletedAt: true },
        orderBy: { changeNo: 'asc' },
        take: SYNC_TASK_OVERFLOW + 1,
      });
      const overflow = taskRows.length > SYNC_TASK_OVERFLOW;

      const processRows = await tx.process.findMany({
        where: { changeNo: range, ...inScope, ...byProject },
        select: { id: true, deletedAt: true },
        orderBy: { changeNo: 'asc' },
      });
      const projectRows = await tx.project.findMany({
        where: {
          changeNo: range,
          ...projectScope,
          ...(projectFilter === null ? {} : { id: { in: [...projectFilter] } }),
        },
        select: { id: true },
        orderBy: { changeNo: 'asc' },
      });

      // 自分の所属の増減は、表示中のプロジェクトの絞り込みに関係なく伝える（見えるプロジェクトが変わるため）。
      // 管理者は全プロジェクトが見えるので、所属の増減で見え方は変わらない。
      const mine = admin
        ? false
        : (await tx.projectMember.count({ where: { userId: me, changeNo: range } })) > 0;
      const memberRows = await tx.projectMember.findMany({
        where: {
          changeNo: range,
          ...byProject,
          // 範囲の外のプロジェクトのメンバーの変更は読まない。自分が外された行も、見えなくなったプロジェクトなので除く。
          ...(admin ? {} : { project: { members: { some: { userId: me, deletedAt: null } } } }),
        },
        select: { projectId: true },
      });

      const changes: Changes = {
        tasks: overflow
          ? { changed: [], deleted: [], overflow: true }
          : {
              changed: taskRows.filter((r) => r.deletedAt === null).map((r) => r.id),
              deleted: taskRows.filter((r) => r.deletedAt !== null).map((r) => r.id),
              overflow: false,
            },
        processes: {
          changed: processRows.filter((r) => r.deletedAt === null).map((r) => r.id),
          deleted: processRows.filter((r) => r.deletedAt !== null).map((r) => r.id),
        },
        projects: { changed: projectRows.map((r) => r.id) },
        members: { changedProjectIds: [...new Set(memberRows.map((r) => r.projectId))], mine },
        global: await changedGlobals(tx, q.since, cursor),
      };
      return { ...base, cursor, reset: false, changes };
    });
  });
}
