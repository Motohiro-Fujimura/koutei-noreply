/**
 * 設定 API（DES-059。API 4.7 #44〜#53・#65・#66）：状態・区分・期限間近日数。
 * #65・#66 は SCR-15 の［変更を保存］用の一括保存（全件を1トランザクションで反映。個別の API も残す）。
 *  - 参照（#44）は全ロール。変更は管理者だけ（権限は権限表 permissions.ts から作る）。
 *  - 変更は書き込みトランザクション（直列化のロック）の中で、実行者がまだ管理者かを読み直してから行い、
 *    監査ログ（settings.*）を同じトランザクションで残す（NFR-012）。
 *  - 論理削除（deleted_at）の状態・区分は一覧に出さない。削除済みのタスク・プロジェクトが参照し続けるため行は残す。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  bulkCategoriesRequestSchema,
  bulkStatusesRequestSchema,
  createCategoryRequestSchema,
  createStatusRequestSchema,
  deleteQuerySchema,
  DUE_SOON_DAYS,
  fieldError,
  reorderRequestSchema,
  SETTING_KEYS,
  STATUS_COUNT,
  todayInJst,
  updateCategoryRequestSchema,
  updateDueSoonDaysRequestSchema,
  updateStatusRequestSchema,
  type BulkCategoriesResponse,
  type BulkStatusesResponse,
  type Category,
  type CategoryListResponse,
  type DueSoonDays,
  type SettingsResponse,
  type Status,
  type StatusListResponse,
} from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { findSqlState } from '../db/sql-state.js';
import { assertActorStillAdmin } from '../auth/actor.js';
import { auditContextOf, writeAudit, type AuditContext } from '../auth/audit.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import { readCursor, type Db } from '../auth/sessions.js';
import { assertUniqueNames, needsTemporaryNames, planBulkReplace } from './bulk-plan.js';
import { planReorder } from './reorder.js';
import { authOf, toDuplicateError, uuidParam, versionConflictError } from './support.js';

const USER_REF = { select: { id: true, displayName: true } } as const;

const STATUS_SELECT = {
  id: true,
  name: true,
  isDone: true,
  sortOrder: true,
  deletedAt: true,
  version: true,
  updatedAt: true,
  updatedBy: USER_REF,
} as const satisfies Prisma.StatusSelect;
type StatusRow = Prisma.StatusGetPayload<{ select: typeof STATUS_SELECT }>;

const CATEGORY_SELECT = {
  id: true,
  name: true,
  sortOrder: true,
  deletedAt: true,
  version: true,
  updatedAt: true,
  updatedBy: USER_REF,
} as const satisfies Prisma.CategorySelect;
type CategoryRow = Prisma.CategoryGetPayload<{ select: typeof CATEGORY_SELECT }>;

const ORDER_BY = [{ sortOrder: 'asc' }, { id: 'asc' }] as const;

export function toStatusDto(row: StatusRow, taskCount?: number): Status {
  return {
    id: row.id,
    name: row.name,
    isDone: row.isDone,
    sortOrder: row.sortOrder,
    version: row.version,
    ...(taskCount === undefined ? {} : { taskCount }),
  };
}

export function toCategoryDto(row: CategoryRow, projectCount?: number): Category {
  return {
    id: row.id,
    name: row.name,
    sortOrder: row.sortOrder,
    version: row.version,
    ...(projectCount === undefined ? {} : { projectCount }),
  };
}

/** settings.value（jsonb）の期限間近日数。範囲外・数値でない値は設定の破損として 500 にする。 */
export function parseDueSoonValue(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < DUE_SOON_DAYS.min ||
    value > DUE_SOON_DAYS.max
  ) {
    throw new Error('settings.due_soon_days の値が不正です');
  }
  return value;
}

/** 一意制約（有効な行の名前）の違反を項目つきの 409 にする。 */
const dup = (): AppError =>
  new AppError('DUPLICATE_VALUE', { errors: [fieldError('name', 'DUPLICATE')] });

/**
 * 一括保存（#65・#66）での一意制約の違反（23505）。直列化のロックの外の書き込み（CLI など）との競合でだけ起きる。
 * 一括保存は複数行をまとめて書くため、制約違反のエラーからどの行かを特定できない（制約名は一意索引の名前で、
 * 行の位置を含まない）。`field: 'name'` のような行に結びつかない項目名を返すと、画面が `items[i].name` の形と
 * 取り違えるので（RV2-015）、項目のない 409 DUPLICATE_VALUE にする。
 */
function bulkDuplicateError(err: unknown): unknown {
  return findSqlState(err) === '23505' ? new AppError('DUPLICATE_VALUE') : err;
}

/** ある行を置換する一括更新に使う、番号が変わる行の1文の UPDATE（statuses・categories。工程は projects.ts）。 */
async function applyStatusOrder(
  tx: Db,
  updates: readonly { id: string; sortOrder: number }[],
  actorId: string,
  now: Date,
): Promise<void> {
  if (updates.length === 0) return;
  const ids = updates.map((u) => u.id);
  const orders = updates.map((u) => u.sortOrder);
  await tx.$executeRaw`
    UPDATE statuses AS t
       SET sort_order = v.ord, version = t.version + 1, updated_at = ${now}::timestamptz, updated_by = ${actorId}::uuid
      FROM unnest(${ids}::uuid[], ${orders}::int[]) AS v(id, ord)
     WHERE t.id = v.id`;
}

async function applyCategoryOrder(
  tx: Db,
  updates: readonly { id: string; sortOrder: number }[],
  actorId: string,
  now: Date,
): Promise<void> {
  if (updates.length === 0) return;
  const ids = updates.map((u) => u.id);
  const orders = updates.map((u) => u.sortOrder);
  await tx.$executeRaw`
    UPDATE categories AS t
       SET sort_order = v.ord, version = t.version + 1, updated_at = ${now}::timestamptz, updated_by = ${actorId}::uuid
      FROM unnest(${ids}::uuid[], ${orders}::int[]) AS v(id, ord)
     WHERE t.id = v.id`;
}

export function registerSettingRoutes(app: FastifyInstance, s: AuthServices): void {
  const { config, prisma } = s;
  const auditCtx = (req: FastifyRequest): AuditContext => auditContextOf(req, config.auditLogIp);

  const statusConflict = (row: StatusRow): AppError =>
    versionConflictError({
      resource: 'status',
      id: row.id,
      deleted: row.deletedAt !== null,
      currentVersion: row.version,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
      current: toStatusDto(row),
    });

  const categoryConflict = (row: CategoryRow): AppError =>
    versionConflictError({
      resource: 'category',
      id: row.id,
      deleted: row.deletedAt !== null,
      currentVersion: row.version,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
      current: toCategoryDto(row),
    });

  async function statusOr404(db: Db, id: string): Promise<StatusRow> {
    const row = await db.status.findUnique({ where: { id }, select: STATUS_SELECT });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  async function categoryOr404(db: Db, id: string): Promise<CategoryRow> {
    const row = await db.category.findUnique({ where: { id }, select: CATEGORY_SELECT });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  const activeStatuses = (db: Db) =>
    db.status.findMany({
      where: { deletedAt: null },
      select: STATUS_SELECT,
      orderBy: [...ORDER_BY],
    });
  const activeCategories = (db: Db) =>
    db.category.findMany({
      where: { deletedAt: null },
      select: CATEGORY_SELECT,
      orderBy: [...ORDER_BY],
    });

  async function statusTaskCounts(db: Db): Promise<Map<string, number>> {
    const rows = await db.task.groupBy({
      by: ['statusId'],
      where: { deletedAt: null },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.statusId, r._count._all]));
  }

  async function categoryProjectCounts(db: Db): Promise<Map<string, number>> {
    // アーカイブ中のプロジェクトも使用中に数える（API 4.7 #52）。
    const rows = await db.project.groupBy({ by: ['categoryId'], _count: { _all: true } });
    return new Map(rows.map((r) => [r.categoryId, r._count._all]));
  }

  async function readDueSoon(db: Db): Promise<DueSoonDays & { row: DueSoonRow }> {
    const row = await db.setting.findUnique({
      where: { key: SETTING_KEYS.dueSoonDays },
      select: { value: true, version: true, updatedAt: true, updatedBy: USER_REF },
    });
    if (row === null) throw new Error('settings.due_soon_days がありません');
    return { value: parseDueSoonValue(row.value), version: row.version, row };
  }
  type DueSoonRow = {
    value: Prisma.JsonValue;
    version: number;
    updatedAt: Date;
    updatedBy: { id: string; displayName: string } | null;
  };

  // ---- #44 GET /settings ----
  app.get(
    '/settings',
    { config: { policy: policyFor(44) } },
    async (req): Promise<SettingsResponse> => {
      const auth = authOf(req);
      const cursor = await readCursor(prisma); // データを読む前の変更番号（DES-061）
      const isAdmin = auth.user.role === 'admin';
      const [statuses, categories, dueSoon, taskCounts, projectCounts] = await Promise.all([
        activeStatuses(prisma),
        activeCategories(prisma),
        readDueSoon(prisma),
        isAdmin ? statusTaskCounts(prisma) : Promise.resolve(null),
        isAdmin ? categoryProjectCounts(prisma) : Promise.resolve(null),
      ]);
      return {
        cursor,
        today: todayInJst(s.now()),
        // 件数は管理者だけ（他の人に見えないプロジェクトの件数を漏らさない）。
        statuses: statuses.map((r) =>
          toStatusDto(r, taskCounts === null ? undefined : (taskCounts.get(r.id) ?? 0)),
        ),
        categories: categories.map((r) =>
          toCategoryDto(r, projectCounts === null ? undefined : (projectCounts.get(r.id) ?? 0)),
        ),
        dueSoonDays: { value: dueSoon.value, version: dueSoon.version },
      };
    },
  );

  // ================= 状態 =================

  // ---- #45 POST /settings/statuses ----
  app.post('/settings/statuses', { config: { policy: policyFor(45) } }, async (req, reply) => {
    const auth = authOf(req);
    const body = parseInput(createStatusRequestSchema, req.body ?? {});
    const ctx = auditCtx(req);
    const row = await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const active = await tx.status.findMany({
        where: { deletedAt: null },
        select: { name: true, sortOrder: true },
      });
      if (active.length >= STATUS_COUNT.max) throw new AppError('STATUS_COUNT_OUT_OF_RANGE');
      if (active.some((r) => r.name === body.name)) throw dup();
      let created: { id: string };
      try {
        created = await tx.status.create({
          data: {
            name: body.name,
            isDone: body.isDone,
            sortOrder: Math.max(0, ...active.map((r) => r.sortOrder)) + 1, // 末尾
            updatedById: auth.user.id,
          },
          select: { id: true },
        });
      } catch (err) {
        throw toDuplicateError(err, 'name');
      }
      await writeAudit(tx, ctx, {
        action: 'settings.status.create',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'status',
        targetId: created.id,
        detail: { name: body.name, isDone: body.isDone },
      });
      return statusOr404(tx, created.id);
    });
    return reply.code(201).send(toStatusDto(row, 0));
  });

  // ---- #46 PATCH /settings/statuses/{id} ----
  app.patch('/settings/statuses/:id', { config: { policy: policyFor(46) } }, async (req) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const body = parseInput(updateStatusRequestSchema, req.body ?? {});
    const now = s.now();
    const ctx = auditCtx(req);
    return s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const current = await statusOr404(tx, id);
      if (current.deletedAt !== null || current.version !== body.version) {
        throw statusConflict(current); // 削除済みは conflict.deleted = true
      }
      const nameChanges = body.name !== undefined && body.name !== current.name;
      const doneChanges = body.isDone !== undefined && body.isDone !== current.isDone;
      const taskCount = await tx.task.count({ where: { statusId: id, deletedAt: null } });
      if (!nameChanges && !doneChanges) return toStatusDto(current, taskCount); // 変更なし

      // 最後の完了扱いの状態は外せない（データ編 J-2）。
      if (doneChanges && body.isDone === false) {
        const others = await tx.status.count({
          where: { deletedAt: null, isDone: true, id: { not: id } },
        });
        if (others === 0) throw new AppError('STATUS_DONE_REQUIRED');
      }
      if (nameChanges) {
        const clash = await tx.status.count({
          where: { deletedAt: null, name: body.name as string, id: { not: id } },
        });
        if (clash > 0) throw dup();
      }
      let updated: { count: number };
      try {
        updated = await tx.status.updateMany({
          where: { id, version: body.version, deletedAt: null },
          data: {
            ...(nameChanges ? { name: body.name } : {}),
            ...(doneChanges ? { isDone: body.isDone } : {}),
            version: { increment: 1 },
            updatedAt: now,
            updatedById: auth.user.id,
          },
        });
      } catch (err) {
        throw toDuplicateError(err, 'name');
      }
      if (updated.count === 0) throw statusConflict(await statusOr404(tx, id));
      await writeAudit(tx, ctx, {
        action: 'settings.status.update',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'status',
        targetId: id,
        detail: {
          ...(nameChanges ? { name: { from: current.name, to: body.name } } : {}),
          ...(doneChanges ? { isDone: { from: current.isDone, to: body.isDone } } : {}),
        },
      });
      return toStatusDto(await statusOr404(tx, id), taskCount);
    });
  });

  // ---- #47 PUT /settings/statuses/order ----
  app.put(
    '/settings/statuses/order',
    { config: { policy: policyFor(47) } },
    async (req): Promise<StatusListResponse> => {
      const auth = authOf(req);
      const body = parseInput(reorderRequestSchema, req.body ?? {});
      const now = s.now();
      const ctx = auditCtx(req);
      return s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const rows = await activeStatuses(tx);
        const plan = planReorder(rows, body.items);
        if (plan.kind === 'conflict') {
          const row = rows.find((r) => r.id === plan.id);
          if (row === undefined) throw new AppError('NOT_FOUND');
          throw statusConflict(row);
        }
        await applyStatusOrder(tx, plan.updates, auth.user.id, now);
        if (plan.updates.length > 0) {
          await writeAudit(tx, ctx, {
            action: 'settings.status.reorder',
            result: 'success',
            actorUserId: auth.user.id,
            targetType: 'status',
            detail: { order: plan.ordered },
          });
        }
        const counts = await statusTaskCounts(tx);
        return {
          items: (await activeStatuses(tx)).map((r) => toStatusDto(r, counts.get(r.id) ?? 0)),
        };
      });
    },
  );

  // ---- #48 DELETE /settings/statuses/{id}?version= ----
  app.delete(
    '/settings/statuses/:id',
    { config: { policy: policyFor(48) } },
    async (req, reply) => {
      const auth = authOf(req);
      const id = uuidParam(req, 'id');
      const query = parseInput(deleteQuerySchema, req.query ?? {});
      const now = s.now();
      const ctx = auditCtx(req);
      await s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const current = await statusOr404(tx, id);
        if (current.deletedAt !== null || current.version !== query.version) {
          throw statusConflict(current);
        }
        // 削除されていないタスクが1件でもあれば不可（REQ-017）。
        const taskCount = await tx.task.count({ where: { statusId: id, deletedAt: null } });
        if (taskCount > 0) throw new AppError('STATUS_IN_USE', { extensions: { taskCount } });
        const active = await tx.status.findMany({
          where: { deletedAt: null },
          select: { id: true, isDone: true },
        });
        if (active.length - 1 < STATUS_COUNT.min) throw new AppError('STATUS_COUNT_OUT_OF_RANGE');
        if (current.isDone && !active.some((r) => r.id !== id && r.isDone)) {
          throw new AppError('STATUS_DONE_REQUIRED');
        }
        const deleted = await tx.status.updateMany({
          where: { id, version: query.version, deletedAt: null },
          data: {
            deletedAt: now,
            version: { increment: 1 },
            updatedAt: now,
            updatedById: auth.user.id,
          },
        });
        if (deleted.count === 0) throw statusConflict(await statusOr404(tx, id));
        await writeAudit(tx, ctx, {
          action: 'settings.status.delete',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'status',
          targetId: id,
          detail: { name: current.name },
        });
      });
      return reply.code(204).send();
    },
  );

  // ---- #65 PUT /settings/statuses（一括保存。RV2-002） ----
  // 望ましい一覧の全体を表示順に受け、1つの書き込みトランザクションで反映する（途中の状態は誰にも見えない）。
  app.put(
    '/settings/statuses',
    { config: { policy: policyFor(65) } },
    async (req): Promise<BulkStatusesResponse> => {
      const auth = authOf(req);
      const body = parseInput(bulkStatusesRequestSchema, req.body ?? {});
      const now = s.now();
      const ctx = auditCtx(req);
      return s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const active = await activeStatuses(tx);
        const ids = body.items.flatMap((i) => (i.id === undefined ? [] : [i.id]));
        const found = await tx.status.findMany({
          where: { id: { in: ids } },
          select: STATUS_SELECT,
        });
        const plan = planBulkReplace({
          active,
          referenced: new Map(found.map((r) => [r.id, r])),
          items: body.items,
          conflict: statusConflict,
        });

        // 要求にない有効な行が、画面の読み込み（baseCursor）より後に作られた・変更されていたら、他の管理者の行を
        // 黙って削除しないよう 409 にする（要求にある行は版番号で確かめ済み）。
        const touched = await tx.status.findFirst({
          where: {
            id: { in: plan.removed.map((r) => r.id) },
            deletedAt: null,
            changeNo: { gt: BigInt(body.baseCursor) },
          },
          select: STATUS_SELECT,
          orderBy: [...ORDER_BY],
        });
        if (touched !== null) throw statusConflict(touched);
        assertUniqueNames(body.items); // 名前の重複 → 業務の規則（使用中・数・完了扱い）の順

        // 使用中の状態は削除できない（REQ-017）。何が使用中かを件数つきで返す。
        const before = await statusTaskCounts(tx);
        const inUse = plan.removed
          .map((r) => ({ id: r.id, name: r.name, taskCount: before.get(r.id) ?? 0 }))
          .filter((r) => r.taskCount > 0);
        if (inUse.length > 0) {
          const taskCount = inUse.reduce((sum, r) => sum + r.taskCount, 0);
          throw new AppError('STATUS_IN_USE', {
            extensions: { id: inUse[0]?.id, taskCount, inUse },
          });
        }
        if (body.items.length < STATUS_COUNT.min || body.items.length > STATUS_COUNT.max) {
          throw new AppError('STATUS_COUNT_OUT_OF_RANGE');
        }
        if (!body.items.some((i) => i.isDone)) throw new AppError('STATUS_DONE_REQUIRED');

        const changed = plan.kept.filter(
          (k) =>
            k.item.name !== k.row.name ||
            k.item.isDone !== k.row.isDone ||
            k.position !== k.row.sortOrder,
        );
        const changes = plan.removed.length + plan.created.length + changed.length;
        if (changes > 0) {
          const stamp = { version: { increment: 1 }, updatedAt: now, updatedById: auth.user.id };
          try {
            // ① 削除（名前を空ける）→ ② 入れ替えがあれば一時の名前 → ③ 名前・完了扱い・順序 → ④ 追加。
            // 一意索引は行ごとに即時に検査されるため、A↔B の入れ替えは一時の名前を挟まないと失敗する。
            if (plan.removed.length > 0) {
              await tx.status.updateMany({
                where: { id: { in: plan.removed.map((r) => r.id) }, deletedAt: null },
                data: { deletedAt: now, ...stamp },
              });
            }
            // 一時の名前の先頭は U+2060（WJ）。入力の検査が 1 行の項目で拒否する文字なので、利用者の名前と衝突しない（SEC-080 ②）。
            if (needsTemporaryNames(plan.kept)) {
              const renamed = plan.kept.filter((k) => k.item.name !== k.row.name);
              await tx.$executeRaw`
                UPDATE statuses AS t SET name = chr(8288) || substr(replace(t.id::text, '-', ''), 1, 20)
                 WHERE t.id = ANY(${renamed.map((k) => k.row.id)}::uuid[])`;
            }
            if (changed.length > 0) {
              const updated = await tx.$queryRaw<{ id: string }[]>`
                UPDATE statuses AS t
                   SET name = v.name, is_done = v.done, sort_order = v.ord, version = t.version + 1,
                       updated_at = ${now}::timestamptz, updated_by = ${auth.user.id}::uuid
                  FROM unnest(${changed.map((k) => k.row.id)}::uuid[], ${changed.map((k) => k.row.version)}::int[],
                              ${changed.map((k) => k.item.name)}::text[], ${changed.map((k) => k.item.isDone)}::boolean[],
                              ${changed.map((k) => k.position)}::int[]) AS v(id, ver, name, done, ord)
                 WHERE t.id = v.id AND t.version = v.ver AND t.deleted_at IS NULL
                 RETURNING t.id`;
              if (updated.length !== changed.length) {
                // 行数が合わない＝版が合わない行がある。最初の行の最新の内容つきで返す（SEC-080 ①。ロックの中なので通常は起きない）。
                const matched = new Set(updated.map((u) => u.id));
                const lost = changed.find((k) => !matched.has(k.row.id));
                const latest =
                  lost === undefined
                    ? null
                    : await tx.status.findUnique({
                        where: { id: lost.row.id },
                        select: STATUS_SELECT,
                      });
                throw latest === null ? new AppError('VERSION_CONFLICT') : statusConflict(latest);
              }
            }
            if (plan.created.length > 0) {
              await tx.status.createMany({
                data: plan.created.map((c) => ({
                  name: c.item.name,
                  isDone: c.item.isDone,
                  sortOrder: c.position,
                  updatedById: auth.user.id,
                })),
              });
            }
          } catch (err) {
            throw bulkDuplicateError(err);
          }
        }

        const after = await activeStatuses(tx);
        if (changes > 0) {
          await writeAudit(tx, ctx, {
            action: 'settings.status.replace',
            result: 'success',
            actorUserId: auth.user.id,
            targetType: 'status',
            detail: {
              created: plan.created.map((c) => ({ name: c.item.name, isDone: c.item.isDone })),
              deleted: plan.removed.map((r) => ({ id: r.id, name: r.name })),
              updated: changed.map((k) => ({
                id: k.row.id,
                ...(k.item.name !== k.row.name
                  ? { name: { from: k.row.name, to: k.item.name } }
                  : {}),
                ...(k.item.isDone !== k.row.isDone
                  ? { isDone: { from: k.row.isDone, to: k.item.isDone } }
                  : {}),
                ...(k.position !== k.row.sortOrder
                  ? { sortOrder: { from: k.row.sortOrder, to: k.position } }
                  : {}),
              })),
              order: after.map((r) => r.id),
            },
          });
        }
        const counts = await statusTaskCounts(tx);
        return {
          items: after.map((r) => toStatusDto(r, counts.get(r.id) ?? 0)),
          cursor: await readCursor(tx),
        };
      });
    },
  );

  // ================= 区分 =================

  // ---- #49 POST /settings/categories ----
  app.post('/settings/categories', { config: { policy: policyFor(49) } }, async (req, reply) => {
    const auth = authOf(req);
    const body = parseInput(createCategoryRequestSchema, req.body ?? {});
    const ctx = auditCtx(req);
    const row = await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const active = await tx.category.findMany({
        where: { deletedAt: null },
        select: { name: true, sortOrder: true },
      });
      if (active.some((r) => r.name === body.name)) throw dup();
      let created: { id: string };
      try {
        created = await tx.category.create({
          data: {
            name: body.name,
            sortOrder: Math.max(0, ...active.map((r) => r.sortOrder)) + 1,
            updatedById: auth.user.id,
          },
          select: { id: true },
        });
      } catch (err) {
        throw toDuplicateError(err, 'name');
      }
      await writeAudit(tx, ctx, {
        action: 'settings.category.create',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'category',
        targetId: created.id,
        detail: { name: body.name },
      });
      return categoryOr404(tx, created.id);
    });
    return reply.code(201).send(toCategoryDto(row, 0));
  });

  // ---- #50 PATCH /settings/categories/{id} ----
  app.patch('/settings/categories/:id', { config: { policy: policyFor(50) } }, async (req) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const body = parseInput(updateCategoryRequestSchema, req.body ?? {});
    const now = s.now();
    const ctx = auditCtx(req);
    return s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const current = await categoryOr404(tx, id);
      if (current.deletedAt !== null || current.version !== body.version) {
        throw categoryConflict(current);
      }
      const projectCount = await tx.project.count({ where: { categoryId: id } });
      if (body.name === current.name) return toCategoryDto(current, projectCount); // 変更なし
      const clash = await tx.category.count({
        where: { deletedAt: null, name: body.name, id: { not: id } },
      });
      if (clash > 0) throw dup();
      let updated: { count: number };
      try {
        updated = await tx.category.updateMany({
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
      if (updated.count === 0) throw categoryConflict(await categoryOr404(tx, id));
      await writeAudit(tx, ctx, {
        action: 'settings.category.update',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'category',
        targetId: id,
        detail: { name: { from: current.name, to: body.name } },
      });
      return toCategoryDto(await categoryOr404(tx, id), projectCount);
    });
  });

  // ---- #51 PUT /settings/categories/order ----
  app.put(
    '/settings/categories/order',
    { config: { policy: policyFor(51) } },
    async (req): Promise<CategoryListResponse> => {
      const auth = authOf(req);
      const body = parseInput(reorderRequestSchema, req.body ?? {});
      const now = s.now();
      const ctx = auditCtx(req);
      return s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const rows = await activeCategories(tx);
        const plan = planReorder(rows, body.items);
        if (plan.kind === 'conflict') {
          const row = rows.find((r) => r.id === plan.id);
          if (row === undefined) throw new AppError('NOT_FOUND');
          throw categoryConflict(row);
        }
        await applyCategoryOrder(tx, plan.updates, auth.user.id, now);
        if (plan.updates.length > 0) {
          await writeAudit(tx, ctx, {
            action: 'settings.category.reorder',
            result: 'success',
            actorUserId: auth.user.id,
            targetType: 'category',
            detail: { order: plan.ordered },
          });
        }
        const counts = await categoryProjectCounts(tx);
        return {
          items: (await activeCategories(tx)).map((r) => toCategoryDto(r, counts.get(r.id) ?? 0)),
        };
      });
    },
  );

  // ---- #52 DELETE /settings/categories/{id}?version= ----
  app.delete(
    '/settings/categories/:id',
    { config: { policy: policyFor(52) } },
    async (req, reply) => {
      const auth = authOf(req);
      const id = uuidParam(req, 'id');
      const query = parseInput(deleteQuerySchema, req.query ?? {});
      const now = s.now();
      const ctx = auditCtx(req);
      await s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const current = await categoryOr404(tx, id);
        if (current.deletedAt !== null || current.version !== query.version) {
          throw categoryConflict(current);
        }
        const projectCount = await tx.project.count({ where: { categoryId: id } });
        if (projectCount > 0) {
          throw new AppError('CATEGORY_IN_USE', { extensions: { projectCount } });
        }
        const deleted = await tx.category.updateMany({
          where: { id, version: query.version, deletedAt: null },
          data: {
            deletedAt: now,
            version: { increment: 1 },
            updatedAt: now,
            updatedById: auth.user.id,
          },
        });
        if (deleted.count === 0) throw categoryConflict(await categoryOr404(tx, id));
        await writeAudit(tx, ctx, {
          action: 'settings.category.delete',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'category',
          targetId: id,
          detail: { name: current.name },
        });
      });
      return reply.code(204).send();
    },
  );

  // ---- #66 PUT /settings/categories（一括保存。RV2-002） ----
  app.put(
    '/settings/categories',
    { config: { policy: policyFor(66) } },
    async (req): Promise<BulkCategoriesResponse> => {
      const auth = authOf(req);
      const body = parseInput(bulkCategoriesRequestSchema, req.body ?? {});
      const now = s.now();
      const ctx = auditCtx(req);
      return s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const active = await activeCategories(tx);
        const ids = body.items.flatMap((i) => (i.id === undefined ? [] : [i.id]));
        const found = await tx.category.findMany({
          where: { id: { in: ids } },
          select: CATEGORY_SELECT,
        });
        const plan = planBulkReplace({
          active,
          referenced: new Map(found.map((r) => [r.id, r])),
          items: body.items,
          conflict: categoryConflict,
        });

        // 要求にない有効な行が、画面の読み込み（baseCursor）より後に作られた・変更されていたら、他の管理者の行を
        // 黙って削除しないよう 409 にする（要求にある行は版番号で確かめ済み）。
        const touched = await tx.category.findFirst({
          where: {
            id: { in: plan.removed.map((r) => r.id) },
            deletedAt: null,
            changeNo: { gt: BigInt(body.baseCursor) },
          },
          select: CATEGORY_SELECT,
          orderBy: [...ORDER_BY],
        });
        if (touched !== null) throw categoryConflict(touched);
        assertUniqueNames(body.items); // 名前の重複 → 業務の規則（使用中・数・完了扱い）の順

        // プロジェクトが使っている区分は削除できない（アーカイブ中も数える）。
        const before = await categoryProjectCounts(tx);
        const inUse = plan.removed
          .map((r) => ({ id: r.id, name: r.name, projectCount: before.get(r.id) ?? 0 }))
          .filter((r) => r.projectCount > 0);
        if (inUse.length > 0) {
          const projectCount = inUse.reduce((sum, r) => sum + r.projectCount, 0);
          throw new AppError('CATEGORY_IN_USE', {
            extensions: { id: inUse[0]?.id, projectCount, inUse },
          });
        }

        const changed = plan.kept.filter(
          (k) => k.item.name !== k.row.name || k.position !== k.row.sortOrder,
        );
        const changes = plan.removed.length + plan.created.length + changed.length;
        if (changes > 0) {
          const stamp = { version: { increment: 1 }, updatedAt: now, updatedById: auth.user.id };
          try {
            if (plan.removed.length > 0) {
              await tx.category.updateMany({
                where: { id: { in: plan.removed.map((r) => r.id) }, deletedAt: null },
                data: { deletedAt: now, ...stamp },
              });
            }
            // 一時の名前の先頭は U+2060（WJ）。入力の検査が 1 行の項目で拒否する文字なので、利用者の名前と衝突しない（SEC-080 ②）。
            if (needsTemporaryNames(plan.kept)) {
              const renamed = plan.kept.filter((k) => k.item.name !== k.row.name);
              await tx.$executeRaw`
                UPDATE categories AS t SET name = chr(8288) || substr(replace(t.id::text, '-', ''), 1, 20)
                 WHERE t.id = ANY(${renamed.map((k) => k.row.id)}::uuid[])`;
            }
            if (changed.length > 0) {
              const updated = await tx.$queryRaw<{ id: string }[]>`
                UPDATE categories AS t
                   SET name = v.name, sort_order = v.ord, version = t.version + 1,
                       updated_at = ${now}::timestamptz, updated_by = ${auth.user.id}::uuid
                  FROM unnest(${changed.map((k) => k.row.id)}::uuid[], ${changed.map((k) => k.row.version)}::int[],
                              ${changed.map((k) => k.item.name)}::text[], ${changed.map((k) => k.position)}::int[])
                       AS v(id, ver, name, ord)
                 WHERE t.id = v.id AND t.version = v.ver AND t.deleted_at IS NULL
                 RETURNING t.id`;
              if (updated.length !== changed.length) {
                // 行数が合わない＝版が合わない行がある。最初の行の最新の内容つきで返す（SEC-080 ①。ロックの中なので通常は起きない）。
                const matched = new Set(updated.map((u) => u.id));
                const lost = changed.find((k) => !matched.has(k.row.id));
                const latest =
                  lost === undefined
                    ? null
                    : await tx.category.findUnique({
                        where: { id: lost.row.id },
                        select: CATEGORY_SELECT,
                      });
                throw latest === null ? new AppError('VERSION_CONFLICT') : categoryConflict(latest);
              }
            }
            if (plan.created.length > 0) {
              await tx.category.createMany({
                data: plan.created.map((c) => ({
                  name: c.item.name,
                  sortOrder: c.position,
                  updatedById: auth.user.id,
                })),
              });
            }
          } catch (err) {
            throw bulkDuplicateError(err);
          }
        }

        const after = await activeCategories(tx);
        if (changes > 0) {
          await writeAudit(tx, ctx, {
            action: 'settings.category.replace',
            result: 'success',
            actorUserId: auth.user.id,
            targetType: 'category',
            detail: {
              created: plan.created.map((c) => ({ name: c.item.name })),
              deleted: plan.removed.map((r) => ({ id: r.id, name: r.name })),
              updated: changed.map((k) => ({
                id: k.row.id,
                ...(k.item.name !== k.row.name
                  ? { name: { from: k.row.name, to: k.item.name } }
                  : {}),
                ...(k.position !== k.row.sortOrder
                  ? { sortOrder: { from: k.row.sortOrder, to: k.position } }
                  : {}),
              })),
              order: after.map((r) => r.id),
            },
          });
        }
        const counts = await categoryProjectCounts(tx);
        return {
          items: after.map((r) => toCategoryDto(r, counts.get(r.id) ?? 0)),
          cursor: await readCursor(tx),
        };
      });
    },
  );

  // ---- #53 PATCH /settings/due-soon-days ----
  app.patch(
    '/settings/due-soon-days',
    { config: { policy: policyFor(53) } },
    async (req): Promise<DueSoonDays> => {
      const auth = authOf(req);
      const body = parseInput(updateDueSoonDaysRequestSchema, req.body ?? {});
      const now = s.now();
      const ctx = auditCtx(req);
      return s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const current = await readDueSoon(tx);
        const conflict = (c: Awaited<ReturnType<typeof readDueSoon>>): AppError =>
          versionConflictError({
            resource: 'setting',
            id: SETTING_KEYS.dueSoonDays,
            deleted: false,
            currentVersion: c.version,
            updatedBy: c.row.updatedBy,
            updatedAt: c.row.updatedAt,
            current: { value: c.value, version: c.version },
          });
        if (current.version !== body.version) throw conflict(current);
        if (current.value === body.value) return { value: current.value, version: current.version };
        const updated = await tx.setting.updateMany({
          where: { key: SETTING_KEYS.dueSoonDays, version: body.version },
          data: {
            value: body.value,
            version: { increment: 1 },
            updatedAt: now,
            updatedById: auth.user.id,
          },
        });
        if (updated.count === 0) throw conflict(await readDueSoon(tx));
        await writeAudit(tx, ctx, {
          action: 'settings.due_soon_days.update',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'setting',
          targetId: SETTING_KEYS.dueSoonDays,
          detail: { from: current.value, to: body.value },
        });
        const after = await readDueSoon(tx);
        return { value: after.value, version: after.version };
      });
    },
  );
}
