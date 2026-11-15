/**
 * プロジェクト・メンバー・工程 API（DES-056。API 4.3 #19〜#32）。
 *  - 参照（#19・#21・#25・#28）は全ロール。担当者・閲覧者はメンバーのプロジェクトだけ（メンバーでなければ 404）。
 *  - 書き込みは管理者だけ。版管理する表への書き込みは書き込みトランザクション（createWriteTransaction）を通し、
 *    最初に実行者がまだ管理者かを読み直す（RV1-007）。
 *  - 判定の順序（API 2.8）：権限（ガード）→ 対象の存在（404）→ アーカイブ中（409）→ 入力（400）→ 版番号（409）。
 *  - 工程の登録・変更・削除は変更履歴（entity_type = process）に、同じトランザクションで記録する（REQ-044）。
 */
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  addMemberRequestSchema,
  codePointLength,
  createProcessRequestSchema,
  createProjectRequestSchema,
  deleteProcessQuerySchema,
  fieldError,
  fromDateOnly,
  isOrdered,
  listProjectsQuerySchema,
  reorderRequestSchema,
  toDateOnly,
  toJstIso,
  updateProcessRequestSchema,
  updateProjectRequestSchema,
  versionRequestSchema,
  type AddMemberResponse,
  type Process,
  type ProcessListItem,
  type ProcessListResponse,
  type Project,
  type ProjectListItem,
  type ProjectListResponse,
  type ProjectMemberListResponse,
} from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { newBatchId, recordHistory } from '../db/change-history.js';
import { assertActorStillAdmin } from '../auth/actor.js';
import { auditContextOf, writeAudit, type AuditContext } from '../auth/audit.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import { readCursor, type AuthContext, type Db } from '../auth/sessions.js';
import { planReorder } from './reorder.js';
import {
  authOf,
  compareJa,
  deferInput,
  toDuplicateError,
  uuidParam,
  validationError,
  versionConflictError,
} from './support.js';

const USER_REF = { select: { id: true, displayName: true } } as const;

const PROJECT_SELECT = {
  id: true,
  name: true,
  description: true,
  startDate: true,
  endDate: true,
  isArchived: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  version: true,
  category: { select: { id: true, name: true } },
  updatedBy: USER_REF,
} as const satisfies Prisma.ProjectSelect;
type ProjectRow = Prisma.ProjectGetPayload<{ select: typeof PROJECT_SELECT }>;

const PROCESS_SELECT = {
  id: true,
  projectId: true,
  name: true,
  sortOrder: true,
  deletedAt: true,
  updatedAt: true,
  version: true,
  updatedBy: USER_REF,
} as const satisfies Prisma.ProcessSelect;
type ProcessRow = Prisma.ProcessGetPayload<{ select: typeof PROCESS_SELECT }>;

const dateOrNull = (d: Date | null): string | null => (d === null ? null : toDateOnly(d));

export function toProjectDto(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    description: row.description,
    startDate: dateOrNull(row.startDate),
    endDate: dateOrNull(row.endDate),
    isArchived: row.isArchived,
    archivedAt: row.archivedAt === null ? null : toJstIso(row.archivedAt),
    createdAt: toJstIso(row.createdAt),
    updatedAt: toJstIso(row.updatedAt),
    lastUpdatedBy: row.updatedBy,
    version: row.version,
  };
}

export function toProcessDto(row: ProcessRow): Process {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    sortOrder: row.sortOrder,
    version: row.version,
    updatedAt: toJstIso(row.updatedAt),
    lastUpdatedBy: row.updatedBy,
  };
}

/** 工程ごとの、削除されていないタスクの数（#28・#30 の taskCount）。 */
async function processTaskCounts(db: Db, projectId: string): Promise<Map<string, number>> {
  const rows = await db.task.groupBy({
    by: ['processId'],
    where: { projectId, deletedAt: null, processId: { not: null } },
    _count: { _all: true },
  });
  return new Map(
    rows.flatMap((r) => (r.processId === null ? [] : [[r.processId, r._count._all] as const])),
  );
}

function toProcessListItems(
  rows: readonly ProcessRow[],
  counts: ReadonlyMap<string, number>,
): ProcessListItem[] {
  return rows.map((r) => ({ ...toProcessDto(r), taskCount: counts.get(r.id) ?? 0 }));
}

/**
 * 説明の監査用の要約（長さと SHA-256 だけ。本文は監査ログに残さない。SEC-074）。
 * 未入力は null。
 */
function describeText(value: string | null): { length: number; sha256: string } | null {
  if (value === null) return null;
  return {
    length: codePointLength(value),
    sha256: createHash('sha256').update(value, 'utf8').digest('hex'),
  };
}

/** 工程の並べ替えで、番号が変わる行を1文で更新する（入力に比例する往復をロックの中で行わない）。 */
async function applyProcessOrder(
  tx: Db,
  updates: readonly { id: string; sortOrder: number }[],
  actorId: string,
  now: Date,
): Promise<void> {
  if (updates.length === 0) return;
  const ids = updates.map((u) => u.id);
  const orders = updates.map((u) => u.sortOrder);
  await tx.$executeRaw`
    UPDATE processes AS p
       SET sort_order = v.ord, version = p.version + 1, updated_at = ${now}::timestamptz, updated_by = ${actorId}::uuid
      FROM unnest(${ids}::uuid[], ${orders}::int[]) AS v(id, ord)
     WHERE p.id = v.id`;
}

export function registerProjectRoutes(app: FastifyInstance, s: AuthServices): void {
  const { config, prisma } = s;
  const auditCtx = (req: FastifyRequest): AuditContext => auditContextOf(req, config.auditLogIp);

  /**
   * 参照できるプロジェクトか（管理者は全部、担当者・閲覧者は有効なメンバーのプロジェクトだけ）。
   * 参照できなければ 404 で存在を伏せる（NFR-010）。
   */
  async function readableProject(db: Db, auth: AuthContext, id: string): Promise<ProjectRow> {
    const row = await db.project.findFirst({
      where: {
        id,
        ...(auth.user.role === 'admin'
          ? {}
          : { members: { some: { userId: auth.user.id, deletedAt: null } } }),
      },
      select: PROJECT_SELECT,
    });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  /** 書き込みの対象のプロジェクト（管理者専用なので範囲の判定は不要。なければ 404）。 */
  async function projectOr404(db: Db, id: string): Promise<ProjectRow> {
    const row = await db.project.findUnique({ where: { id }, select: PROJECT_SELECT });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  const assertNotArchived = (project: { isArchived: boolean }): void => {
    if (project.isArchived) throw new AppError('PROJECT_ARCHIVED');
  };

  function projectConflict(row: ProjectRow): AppError {
    return versionConflictError({
      resource: 'project',
      id: row.id,
      deleted: false,
      currentVersion: row.version,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
      current: toProjectDto(row),
    });
  }

  function processConflict(row: ProcessRow): AppError {
    return versionConflictError({
      resource: 'process',
      id: row.id,
      deleted: row.deletedAt !== null,
      currentVersion: row.version,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
      current: toProcessDto(row),
    });
  }

  async function assertCategoryUsable(db: Db, categoryId: string): Promise<void> {
    const category = await db.category.findFirst({
      where: { id: categoryId, deletedAt: null },
      select: { id: true },
    });
    if (category === null) throw validationError('categoryId', 'INVALID_REFERENCE');
  }

  async function assertProjectNameFree(db: Db, name: string, exceptId?: string): Promise<void> {
    const dup = await db.project.findFirst({
      where: { name, ...(exceptId === undefined ? {} : { id: { not: exceptId } }) },
      select: { id: true },
    });
    if (dup !== null) throw new AppError('DUPLICATE_VALUE', { errors: [dupError('name')] });
  }

  // ---- #19 GET /projects ----
  app.get(
    '/projects',
    { config: { policy: policyFor(19) } },
    async (req): Promise<ProjectListResponse> => {
      const auth = authOf(req);
      const query = parseInput(listProjectsQuerySchema, req.query ?? {});
      const cursor = await readCursor(prisma); // データを読む前の変更番号（DES-061）
      const rows = await prisma.project.findMany({
        where: {
          ...(query.includeArchived ? {} : { isArchived: false }),
          ...(auth.user.role === 'admin'
            ? {}
            : { members: { some: { userId: auth.user.id, deletedAt: null } } }),
        },
        select: PROJECT_SELECT,
      });
      const ids = rows.map((r) => r.id);
      const [members, tasks] = await Promise.all([
        prisma.projectMember.groupBy({
          by: ['projectId'],
          where: { projectId: { in: ids }, deletedAt: null },
          _count: { _all: true },
        }),
        prisma.task.groupBy({
          by: ['projectId'],
          where: { projectId: { in: ids }, deletedAt: null },
          _count: { _all: true },
          _avg: { progress: true },
        }),
      ]);
      const memberCount = new Map(members.map((m) => [m.projectId, m._count._all]));
      const taskStats = new Map(tasks.map((t) => [t.projectId, t]));
      const items: ProjectListItem[] = rows
        .sort((a, b) => compareJa(a.name, b.name) || a.id.localeCompare(b.id))
        .map((row) => {
          const stat = taskStats.get(row.id);
          const avg = stat?._avg.progress;
          return {
            ...toProjectDto(row),
            memberCount: memberCount.get(row.id) ?? 0,
            taskCount: stat?._count._all ?? 0,
            // 削除済みを除く所属タスクの進捗率の単純平均（整数に四捨五入。0件は null。REQ-042）。
            progressPercent: avg === undefined || avg === null ? null : Math.round(Number(avg)),
          };
        });
      return { items, cursor };
    },
  );

  // ---- #20 POST /projects ----
  app.post('/projects', { config: { policy: policyFor(20) } }, async (req, reply) => {
    const auth = authOf(req);
    const body = parseInput(createProjectRequestSchema, req.body ?? {});
    const ctx = auditCtx(req);
    const row = await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      await assertCategoryUsable(tx, body.categoryId);
      await assertProjectNameFree(tx, body.name);
      let created: { id: string };
      try {
        created = await tx.project.create({
          data: {
            name: body.name,
            categoryId: body.categoryId,
            description: body.description ?? null,
            startDate: body.startDate == null ? null : fromDateOnly(body.startDate),
            endDate: body.endDate == null ? null : fromDateOnly(body.endDate),
            updatedById: auth.user.id,
          },
          select: { id: true },
        });
      } catch (err) {
        throw toDuplicateError(err, 'name');
      }
      await writeAudit(tx, ctx, {
        action: 'project.create',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'project',
        targetId: created.id,
      });
      return projectOr404(tx, created.id);
    });
    return reply.code(201).send(toProjectDto(row));
  });

  // ---- #21 GET /projects/{id} ----
  app.get('/projects/:id', { config: { policy: policyFor(21) } }, async (req) => {
    const auth = authOf(req);
    return toProjectDto(await readableProject(prisma, auth, uuidParam(req, 'id')));
  });

  // ---- #22 PATCH /projects/{id} ----
  app.patch('/projects/:id', { config: { policy: policyFor(22) } }, async (req) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const input = deferInput(updateProjectRequestSchema, req.body ?? {});
    const ctx = auditCtx(req);
    return s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const current = await projectOr404(tx, id);
      assertNotArchived(current);
      const body = input();
      if (current.version !== body.version) throw projectConflict(current);

      const next = {
        name: body.name ?? current.name,
        categoryId: body.categoryId ?? current.category.id,
        description: body.description === undefined ? current.description : body.description,
        startDate: body.startDate === undefined ? dateOrNull(current.startDate) : body.startDate,
        endDate: body.endDate === undefined ? dateOrNull(current.endDate) : body.endDate,
      };
      const changed =
        next.name !== current.name ||
        next.categoryId !== current.category.id ||
        next.description !== current.description ||
        next.startDate !== dateOrNull(current.startDate) ||
        next.endDate !== dateOrNull(current.endDate);
      if (!changed) return toProjectDto(current); // 変更なしは版を進めない（B-25②と同じ）

      // 片方だけ送られた日付も、保存済みの値と合わせて前後を確かめる。
      if (!isOrdered(next.startDate, next.endDate)) throw validationError('endDate', 'DATE_ORDER');
      if (next.categoryId !== current.category.id) await assertCategoryUsable(tx, next.categoryId);
      if (next.name !== current.name) await assertProjectNameFree(tx, next.name, id);

      let updated: { count: number };
      try {
        updated = await tx.project.updateMany({
          where: { id, version: body.version },
          data: {
            name: next.name,
            categoryId: next.categoryId,
            description: next.description,
            startDate: next.startDate === null ? null : fromDateOnly(next.startDate),
            endDate: next.endDate === null ? null : fromDateOnly(next.endDate),
            version: { increment: 1 },
            updatedAt: s.now(),
            updatedById: auth.user.id,
          },
        });
      } catch (err) {
        throw toDuplicateError(err, 'name');
      }
      if (updated.count === 0) throw projectConflict(await projectOr404(tx, id));
      // 変更した項目と前後の値（説明は長さと SHA-256 だけ）。乗っ取られた管理者の改ざんを後から追えるように（SEC-074）。
      await writeAudit(tx, ctx, {
        action: 'project.update',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'project',
        targetId: id,
        detail: {
          ...(next.name !== current.name ? { name: { from: current.name, to: next.name } } : {}),
          ...(next.categoryId !== current.category.id
            ? { categoryId: { from: current.category.id, to: next.categoryId } }
            : {}),
          ...(next.description !== current.description
            ? {
                description: {
                  from: describeText(current.description),
                  to: describeText(next.description),
                },
              }
            : {}),
          ...(next.startDate !== dateOrNull(current.startDate)
            ? { startDate: { from: dateOrNull(current.startDate), to: next.startDate } }
            : {}),
          ...(next.endDate !== dateOrNull(current.endDate)
            ? { endDate: { from: dateOrNull(current.endDate), to: next.endDate } }
            : {}),
        },
      });
      return toProjectDto(await projectOr404(tx, id));
    });
  });

  // ---- #23 POST /projects/{id}/archive・#24 POST /projects/{id}/restore ----
  function registerArchiveToggle(path: 'archive' | 'restore'): void {
    const archive = path === 'archive';
    app.post(
      `/projects/:id/${path}`,
      { config: { policy: policyFor(archive ? 23 : 24) } },
      async (req) => {
        const auth = authOf(req);
        const id = uuidParam(req, 'id');
        const input = deferInput(versionRequestSchema, req.body ?? {});
        const now = s.now();
        const ctx = auditCtx(req);
        return s.writeTx(async (tx) => {
          await assertActorStillAdmin(tx, auth);
          const current = await projectOr404(tx, id);
          // アーカイブ中への書き込みは復元以外 409（REQ-008）。アーカイブ済みの再アーカイブも同じ。
          if (archive) assertNotArchived(current);
          const body = input();
          if (current.version !== body.version) throw projectConflict(current);
          if (!archive && !current.isArchived) return toProjectDto(current); // 復元済み：変更なし
          const updated = await tx.project.updateMany({
            where: { id, version: body.version },
            data: {
              isArchived: archive,
              archivedAt: archive ? now : null,
              version: { increment: 1 },
              updatedAt: now,
              updatedById: auth.user.id,
            },
          });
          if (updated.count === 0) throw projectConflict(await projectOr404(tx, id));
          await writeAudit(tx, ctx, {
            action: archive ? 'project.archive' : 'project.restore',
            result: 'success',
            actorUserId: auth.user.id,
            targetType: 'project',
            targetId: id,
          });
          return toProjectDto(await projectOr404(tx, id));
        });
      },
    );
  }
  registerArchiveToggle('archive');
  registerArchiveToggle('restore');

  // ---- #25 GET /projects/{id}/members ----
  app.get(
    '/projects/:id/members',
    { config: { policy: policyFor(25) } },
    async (req): Promise<ProjectMemberListResponse> => {
      const auth = authOf(req);
      const project = await readableProject(prisma, auth, uuidParam(req, 'id'));
      const rows = await prisma.projectMember.findMany({
        where: { projectId: project.id, deletedAt: null },
        select: {
          addedAt: true,
          user: { select: { id: true, displayName: true, isActive: true, role: true } },
        },
      });
      const isAdmin = auth.user.role === 'admin';
      rows.sort(
        (a, b) =>
          compareJa(a.user.displayName, b.user.displayName) || a.user.id.localeCompare(b.user.id),
      );
      return {
        items: rows.map((r) => ({
          user: { id: r.user.id, displayName: r.user.displayName, isActive: r.user.isActive },
          // 権限は管理者にだけ返す（他の人に権限の一覧を見せない）。
          ...(isAdmin ? { role: r.user.role } : {}),
          addedAt: toJstIso(r.addedAt),
        })),
      };
    },
  );

  // ---- #26 POST /projects/{id}/members ----
  app.post('/projects/:id/members', { config: { policy: policyFor(26) } }, async (req, reply) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const input = deferInput(addMemberRequestSchema, req.body ?? {});
    const now = s.now();
    const ctx = auditCtx(req);
    const result = await s.writeTx(
      async (tx): Promise<{ created: boolean; dto: AddMemberResponse }> => {
        await assertActorStillAdmin(tx, auth);
        const project = await projectOr404(tx, id);
        assertNotArchived(project);
        const { userId } = input();
        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { id: true, displayName: true, isActive: true, anonymizedAt: true },
        });
        if (user === null) throw validationError('userId', 'INVALID_REFERENCE');
        // 無効・匿名化済みの利用者は追加できない（API 4.3 #26）。
        if (!user.isActive || user.anonymizedAt !== null)
          throw validationError('userId', 'USER_INACTIVE');

        const existing = await tx.projectMember.findUnique({
          where: { projectId_userId: { projectId: id, userId } },
          select: { addedAt: true, deletedAt: true },
        });
        const ref = { id: user.id, displayName: user.displayName, isActive: user.isActive };
        if (existing !== null && existing.deletedAt === null) {
          // すでにメンバー：冪等（変更なし・記録なし）。
          return { created: false, dto: { user: ref, addedAt: toJstIso(existing.addedAt) } };
        }
        // 再追加は除外済みの行を戻す（主キーが同じため）。追加した日時は戻した日時にする。
        if (existing === null) {
          await tx.projectMember.create({
            data: { projectId: id, userId, addedAt: now, addedById: auth.user.id },
          });
        } else {
          await tx.projectMember.update({
            where: { projectId_userId: { projectId: id, userId } },
            data: { deletedAt: null, addedAt: now, addedById: auth.user.id },
          });
        }
        await writeAudit(tx, ctx, {
          action: 'project.member.add',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'project',
          targetId: id,
          detail: { userId },
        });
        return { created: true, dto: { user: ref, addedAt: toJstIso(now) } };
      },
    );
    return reply.code(result.created ? 201 : 200).send(result.dto);
  });

  // ---- #27 DELETE /projects/{id}/members/{userId} ----
  app.delete(
    '/projects/:id/members/:userId',
    { config: { policy: policyFor(27) } },
    async (req, reply) => {
      const auth = authOf(req);
      const id = uuidParam(req, 'id');
      const userId = uuidParam(req, 'userId');
      const now = s.now();
      const ctx = auditCtx(req);
      await s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const project = await projectOr404(tx, id);
        assertNotArchived(project);
        // 除外してもタスクの担当者の値は変えない（既存の値は保つ。REQ-009）。
        const removed = await tx.projectMember.updateMany({
          where: { projectId: id, userId, deletedAt: null },
          data: { deletedAt: now },
        });
        if (removed.count === 0) throw new AppError('NOT_FOUND'); // メンバーでない（冪等とせず 404）
        await writeAudit(tx, ctx, {
          action: 'project.member.remove',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'project',
          targetId: id,
          detail: { userId },
        });
      });
      return reply.code(204).send();
    },
  );

  // ---- #28 GET /projects/{id}/processes ----
  app.get(
    '/projects/:id/processes',
    { config: { policy: policyFor(28) } },
    async (req): Promise<ProcessListResponse> => {
      const auth = authOf(req);
      const project = await readableProject(prisma, auth, uuidParam(req, 'id'));
      const rows = await prisma.process.findMany({
        where: { projectId: project.id, deletedAt: null },
        select: PROCESS_SELECT,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      });
      return { items: toProcessListItems(rows, await processTaskCounts(prisma, project.id)) };
    },
  );

  async function assertProcessNameFree(
    db: Db,
    projectId: string,
    name: string,
    exceptId?: string,
  ): Promise<void> {
    const dup = await db.process.findFirst({
      where: {
        projectId,
        name,
        deletedAt: null,
        ...(exceptId === undefined ? {} : { id: { not: exceptId } }),
      },
      select: { id: true },
    });
    if (dup !== null) throw new AppError('DUPLICATE_VALUE', { errors: [dupError('name')] });
  }

  // ---- #29 POST /projects/{id}/processes ----
  app.post('/projects/:id/processes', { config: { policy: policyFor(29) } }, async (req, reply) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const input = deferInput(createProcessRequestSchema, req.body ?? {});
    const row = await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const project = await projectOr404(tx, id);
      assertNotArchived(project);
      const body = input();
      await assertProcessNameFree(tx, id, body.name);
      const last = await tx.process.aggregate({
        where: { projectId: id, deletedAt: null },
        _max: { sortOrder: true },
      });
      let created: { id: string };
      try {
        created = await tx.process.create({
          data: {
            projectId: id,
            name: body.name,
            sortOrder: (last._max.sortOrder ?? 0) + 1, // 末尾に追加
            updatedById: auth.user.id,
          },
          select: { id: true },
        });
      } catch (err) {
        throw toDuplicateError(err, 'name');
      }
      await recordHistory(tx, {
        batchId: newBatchId(),
        actorId: auth.user.id,
        rows: [
          {
            entityType: 'process',
            entityId: created.id,
            projectId: id,
            operation: 'create',
            newValue: body.name,
          },
        ],
      });
      return tx.process.findUniqueOrThrow({ where: { id: created.id }, select: PROCESS_SELECT });
    });
    return reply.code(201).send(toProcessDto(row));
  });

  // ---- #30 PUT /projects/{id}/processes/order ----
  app.put(
    '/projects/:id/processes/order',
    { config: { policy: policyFor(30) } },
    async (req): Promise<ProcessListResponse> => {
      const auth = authOf(req);
      const id = uuidParam(req, 'id');
      const input = deferInput(reorderRequestSchema, req.body ?? {});
      const now = s.now();
      return s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const project = await projectOr404(tx, id);
        assertNotArchived(project);
        const body = input();
        const rows = await tx.process.findMany({
          where: { projectId: id, deletedAt: null },
          select: PROCESS_SELECT,
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        });
        const plan = planReorder(rows, body.items);
        if (plan.kind === 'conflict') {
          const row = rows.find((r) => r.id === plan.id);
          if (row === undefined) throw new AppError('NOT_FOUND');
          throw processConflict(row);
        }
        // 並び順だけの変更は変更履歴に残さない（データ編 2.10）。
        await applyProcessOrder(tx, plan.updates, auth.user.id, now);
        const after = await tx.process.findMany({
          where: { projectId: id, deletedAt: null },
          select: PROCESS_SELECT,
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        });
        return { items: toProcessListItems(after, await processTaskCounts(tx, id)) };
      });
    },
  );

  /** 工程の行と、その所属プロジェクトのアーカイブ状態。削除済みの行も返す（呼び出し側が 409 にする）。 */
  async function processWithProject(db: Db, id: string) {
    const row = await db.process.findUnique({
      where: { id },
      select: { ...PROCESS_SELECT, project: { select: { isArchived: true } } },
    });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  // ---- #31 PATCH /processes/{id} ----
  app.patch('/processes/:id', { config: { policy: policyFor(31) } }, async (req) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const input = deferInput(updateProcessRequestSchema, req.body ?? {});
    const now = s.now();
    return s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const current = await processWithProject(tx, id);
      assertNotArchived(current.project);
      const body = input();
      if (current.deletedAt !== null || current.version !== body.version) {
        throw processConflict(current); // 削除済みは conflict.deleted = true
      }
      if (body.name === current.name) return toProcessDto(current); // 変更なしは版を進めない
      await assertProcessNameFree(tx, current.projectId, body.name, id);
      let updated: { count: number };
      try {
        updated = await tx.process.updateMany({
          where: { id, version: body.version, deletedAt: null },
          data: {
            name: body.name,
            version: { increment: 1 },
            updatedAt: now,
            updatedById: auth.user.id,
          },
        });
      } catch (err) {
        throw toDuplicateError(err, 'name');
      }
      if (updated.count === 0) throw processConflict(await processWithProject(tx, id));
      await recordHistory(tx, {
        batchId: newBatchId(),
        actorId: auth.user.id,
        rows: [
          {
            entityType: 'process',
            entityId: id,
            projectId: current.projectId,
            operation: 'update',
            fieldName: 'name',
            oldValue: current.name,
            newValue: body.name,
          },
        ],
      });
      return toProcessDto(
        await tx.process.findUniqueOrThrow({ where: { id }, select: PROCESS_SELECT }),
      );
    });
  });

  // ---- #32 DELETE /processes/{id}?version=&moveTasksToNone= ----
  app.delete('/processes/:id', { config: { policy: policyFor(32) } }, async (req, reply) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const input = deferInput(deleteProcessQuerySchema, req.query ?? {});
    const now = s.now();
    await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const current = await processWithProject(tx, id);
      assertNotArchived(current.project);
      const query = input();
      if (current.deletedAt !== null || current.version !== query.version) {
        throw processConflict(current);
      }
      const taskCount = await tx.task.count({ where: { processId: id, deletedAt: null } });
      if (taskCount > 0 && !query.moveTasksToNone) {
        // 画面が「工程なしに移す／やめる」を選ばせ、移すなら moveTasksToNone=true で再実行する（REQ-013）。
        throw new AppError('PROCESS_HAS_TASKS', { extensions: { taskCount } });
      }
      const batchId = newBatchId();
      if (taskCount > 0) {
        // 所属タスクを工程なしにして、タスクごとに履歴（項目 process。変更後は NULL）を残す。1文ずつの集合演算で行う
        //（件数に比例する往復をロックの中で行わない）。工程自身の delete と同じ batch_id。
        await tx.$executeRaw`
          WITH moved AS (
            UPDATE tasks
               SET process_id = NULL, version = version + 1, updated_at = ${now}::timestamptz, updated_by = ${auth.user.id}::uuid
             WHERE process_id = ${id}::uuid AND deleted_at IS NULL
         RETURNING id, project_id)
          INSERT INTO change_histories (batch_id, entity_type, entity_id, project_id, operation, field_name, old_value, new_value, actor_id)
          SELECT ${batchId}::uuid, 'task'::history_entity, m.id, m.project_id, 'update'::history_op, 'process', ${current.name}::text, NULL, ${auth.user.id}::uuid
            FROM moved m`;
      }
      const deleted = await tx.process.updateMany({
        where: { id, version: query.version, deletedAt: null },
        data: {
          deletedAt: now,
          version: { increment: 1 },
          updatedAt: now,
          updatedById: auth.user.id,
        },
      });
      if (deleted.count === 0) throw processConflict(await processWithProject(tx, id));
      await recordHistory(tx, {
        batchId,
        actorId: auth.user.id,
        rows: [
          {
            entityType: 'process',
            entityId: id,
            projectId: current.projectId,
            operation: 'delete',
            oldValue: current.name,
          },
        ],
      });
    });
    return reply.code(204).send();
  });
}

/** 重複の項目つきエラー。 */
function dupError(field: string) {
  return fieldError(field, 'DUPLICATE');
}
