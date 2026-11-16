/**
 * タスク・ビュー API（DES-057・058。API 4.4 #34〜#38、4.5 #33・#41）。
 *  - 参照（#33・#35・#41）は全ロール。担当者・閲覧者はメンバーのプロジェクトだけ（メンバーでなければ 404。存在を伏せる）。
 *  - 登録・編集・移動（#34・#36・#37）は管理者と担当者（メンバーのプロジェクトだけ。閲覧者は 403）。削除（#38）は管理者だけ。
 *  - 判定の順序（API 2.8）：権限（ガード）→ 実行者の読み直し → 対象の存在・メンバー（404）→ アーカイブ中（409）→
 *    入力の検査（400）→ 版番号・削除済み（409）→ 参照先・業務規則（400）。
 *  - 書き込みは書き込みトランザクションを通し（最初に直列化のロック）、更新は `WHERE id AND version AND deleted_at IS NULL`
 *    の条件付き更新。変更履歴は同じトランザクションで、変更のあった項目ごとに1行（同じ batch_id。データ編 2.10）。
 *  - 並び順だけの変更は履歴に残さないが、版番号は上がる（動かしたカードの楽観ロック）。前後のカードの版番号は変えない。
 */
import type { FastifyInstance } from 'fastify';
import {
  createTaskRequestSchema,
  deleteQuerySchema,
  fieldError,
  fromDateOnly,
  SETTING_KEYS,
  isUuid,
  kanbanQuerySchema,
  listTasksQuerySchema,
  moveTaskRequestSchema,
  taskOrderIssues,
  todayInJst,
  toDateOnly,
  updateTaskRequestSchema,
  type FieldError,
  type KanbanResponse,
  type Task,
  type TaskListResponse,
} from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { newBatchId, recordHistory } from '../db/change-history.js';
import { assertActorStillAdmin, assertActorStillWriter } from '../auth/actor.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import { readCursor, type AuthContext, type Db } from '../auth/sessions.js';
import { parseDueSoonValue } from './settings.js';
import { authOf, deferInput, uuidParam, versionConflictError } from './support.js';
import {
  CARD_SELECT,
  LIST_SELECT,
  toKanbanCard,
  toTaskDto,
  toTaskListItem,
  TASK_SELECT,
  type TaskRow,
} from './task-dto.js';
import { diffTask, updateHistoryRows, type TaskValues } from './task-history.js';
import { placeInColumn, type Anchor } from './task-placement.js';
import { buildTaskQuery, countTasks, selectKanbanTaskIds, selectTaskIds } from './task-query.js';

/** 一度に Prisma へ渡す ID の数（バインド変数の上限に当たらないように分ける）。 */
const ID_CHUNK = 2_000;

const taskValuesOf = (row: TaskRow): TaskValues => ({
  name: row.name,
  statusId: row.statusId,
  statusName: row.status.name,
  processId: row.processId,
  processName: row.process?.name ?? null,
  plannedStartDate: row.plannedStartDate === null ? null : toDateOnly(row.plannedStartDate),
  plannedEndDate: row.plannedEndDate === null ? null : toDateOnly(row.plannedEndDate),
  plannedHours: row.plannedHours === null ? null : row.plannedHours.toFixed(2),
  actualHours: row.actualHours === null ? null : row.actualHours.toFixed(2),
  plannedAssigneeId: row.plannedAssigneeId,
  actualAssigneeId: row.actualAssigneeId,
  actualStartAt: row.actualStartAt,
  actualEndAt: row.actualEndAt,
  progress: row.progress,
  memo: row.memo,
});

/** 変更後の値（TaskValues）を、DB の更新用の列にする。 */
function columnsOf(v: TaskValues) {
  return {
    name: v.name,
    statusId: v.statusId,
    processId: v.processId,
    plannedStartDate: v.plannedStartDate === null ? null : fromDateOnly(v.plannedStartDate),
    plannedEndDate: v.plannedEndDate === null ? null : fromDateOnly(v.plannedEndDate),
    plannedHours: v.plannedHours,
    actualHours: v.actualHours,
    plannedAssigneeId: v.plannedAssigneeId,
    actualAssigneeId: v.actualAssigneeId,
    actualStartAt: v.actualStartAt,
    actualEndAt: v.actualEndAt,
    progress: v.progress,
    memo: v.memo,
  };
}

/** 入力の中の projectId（登録のとき、検査の前に対象のプロジェクトを決めるため）。形式が UUID でなければ null。 */
function rawProjectId(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('projectId' in body)) return null;
  const v = (body as Record<string, unknown>)['projectId'];
  return typeof v === 'string' && isUuid(v) ? v : null;
}

/** 項目の誤りをまとめた 400。 */
function validationErrors(errors: readonly FieldError[]): AppError {
  return new AppError('VALIDATION_FAILED', {
    detail: `${errors.length} 件の項目を確認してください。`,
    errors: [...errors],
  });
}

export function registerTaskRoutes(app: FastifyInstance, s: AuthServices): void {
  const { prisma } = s;

  // ---------- 共通の部品 ----------

  const scopeWhere = (auth: AuthContext): Prisma.TaskWhereInput =>
    auth.user.role === 'admin'
      ? {}
      : { project: { members: { some: { userId: auth.user.id, deletedAt: null } } } };

  /** 参照できるプロジェクトか（管理者は全部、ほかは有効なメンバーのプロジェクトだけ）。なければ 404。 */
  async function accessibleProject(db: Db, auth: AuthContext, id: string) {
    const row = await db.project.findFirst({
      where: {
        id,
        ...(auth.user.role === 'admin'
          ? {}
          : { members: { some: { userId: auth.user.id, deletedAt: null } } }),
      },
      select: { id: true, isArchived: true },
    });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  /** 書き込みの対象のタスク（削除済みも返す。呼び出し側が 409 にする）。参照できなければ 404。 */
  async function taskForWrite(db: Db, auth: AuthContext, id: string): Promise<TaskRow> {
    const row = await db.task.findFirst({
      where: { id, ...scopeWhere(auth) },
      select: TASK_SELECT,
    });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  function taskConflict(row: TaskRow): AppError {
    return versionConflictError({
      resource: 'task',
      id: row.id,
      deleted: row.deletedAt !== null,
      currentVersion: row.version,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
      current: toTaskDto(row),
    });
  }

  /** 条件付き更新が 0 行だったときの最新の内容つきの 409（認可の後なので、削除された・版が違うのどちらか）。 */
  async function conflictAfterLostUpdate(db: Db, id: string): Promise<AppError> {
    const latest = await db.task.findUnique({ where: { id }, select: TASK_SELECT });
    return latest === null ? new AppError('NOT_FOUND') : taskConflict(latest);
  }

  async function readDueSoonDays(db: Db): Promise<number> {
    const row = await db.setting.findUnique({
      where: { key: SETTING_KEYS.dueSoonDays },
      select: { value: true },
    });
    if (row === null) throw new Error('settings.due_soon_days がありません');
    return parseDueSoonValue(row.value);
  }

  /** ID の列の順に読む（バインド変数の上限を避けて分けて読む）。`fetch` は、渡した ID のタスクを返す。 */
  async function loadInOrder<R extends { id: string }>(
    ids: readonly string[],
    fetch: (chunk: string[]) => Promise<R[]>,
  ): Promise<R[]> {
    const byId = new Map<string, R>();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      for (const r of await fetch(ids.slice(i, i + ID_CHUNK))) byId.set(r.id, r);
    }
    return ids.flatMap((id) => {
      const r = byId.get(id);
      return r === undefined ? [] : [r];
    });
  }

  /**
   * 一覧・かんばんの読み取りを、同じ時点の読み取り専用トランザクション（REPEATABLE READ）で行う（RV3-019）。
   * 件数と行、状態と ID が食い違わない。書き込みの直列化のロックは取らない（読み取りは書き込みを止めない）。
   */
  function readSnapshot<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return fn(tx);
      },
      { isolationLevel: 'RepeatableRead', timeout: 30_000, maxWait: 5_000 },
    );
  }

  /** 絞り込みの `projectId`：1つでも参照できなければ 404（API 4.5）。 */
  async function assertProjectsAccessible(
    db: Db,
    auth: AuthContext,
    ids: readonly string[] | undefined,
  ): Promise<void> {
    if (ids === undefined || ids.length === 0) return;
    const unique = [...new Set(ids)];
    const found = await db.project.count({
      where: {
        id: { in: unique },
        ...(auth.user.role === 'admin'
          ? {}
          : { members: { some: { userId: auth.user.id, deletedAt: null } } }),
      },
    });
    if (found !== unique.length) throw new AppError('NOT_FOUND');
  }

  /**
   * 参照先の検査（API 2.6.1）：状態は有効なもの、工程は同じプロジェクトの有効なもの、担当者は有効な利用者で
   * そのプロジェクトのメンバー。検査するのは「値を変えるとき」だけ（呼び出し側が渡した項目だけを見る）。
   * 誤りは項目ごとにまとめて 400。
   */
  async function checkReferences(
    db: Db,
    projectId: string,
    refs: {
      statusId?: string | undefined;
      processId?: string | null | undefined;
      plannedAssigneeId?: string | null | undefined;
      actualAssigneeId?: string | null | undefined;
    },
    extra: readonly FieldError[],
  ): Promise<{
    status: { id: string; name: string; isDone: boolean } | null;
    processName: string | null;
  }> {
    const errors: FieldError[] = [...extra];
    let status: { id: string; name: string; isDone: boolean } | null = null;
    let processName: string | null = null;

    if (refs.statusId !== undefined) {
      status = await db.status.findFirst({
        where: { id: refs.statusId, deletedAt: null },
        select: { id: true, name: true, isDone: true },
      });
      if (status === null) errors.push(fieldError('statusId', 'INVALID_REFERENCE'));
    }
    if (typeof refs.processId === 'string') {
      const process = await db.process.findFirst({
        where: { id: refs.processId, projectId, deletedAt: null },
        select: { name: true },
      });
      if (process === null) errors.push(fieldError('processId', 'INVALID_REFERENCE'));
      else processName = process.name;
    }
    for (const field of ['plannedAssigneeId', 'actualAssigneeId'] as const) {
      const userId = refs[field];
      if (typeof userId !== 'string') continue;
      // メンバーかを先に確かめる。メンバーでなければ、利用者の存在・有効かどうかにかかわらず同じ NOT_A_MEMBER
      // （同じプロジェクトにいない人の在籍・退職の状態を、ID から推測させない。SEC-084）。
      const member = await db.projectMember.findFirst({
        where: { projectId, userId, deletedAt: null },
        select: { user: { select: { isActive: true, anonymizedAt: true } } },
      });
      if (member === null) errors.push(fieldError(field, 'NOT_A_MEMBER'));
      else if (!member.user.isActive || member.user.anonymizedAt !== null) {
        errors.push(fieldError(field, 'USER_INACTIVE'));
      }
    }
    if (errors.length > 0) throw validationErrors(errors);
    return { status, processName };
  }

  const orderErrors = (v: TaskValues): FieldError[] =>
    taskOrderIssues({
      plannedStartDate: v.plannedStartDate,
      plannedEndDate: v.plannedEndDate,
      actualStartAt: v.actualStartAt,
      actualEndAt: v.actualEndAt,
    }).map((i) => fieldError(i.field, i.code));

  // ---------- #34 POST /tasks ----------
  app.post('/tasks', { config: { policy: policyFor(34) } }, async (req, reply) => {
    const auth = authOf(req);
    const input = deferInput(createTaskRequestSchema, req.body ?? {});
    const projectId = rawProjectId(req.body);
    const now = s.now();
    const row = await s.writeTx(async (tx) => {
      await assertActorStillWriter(tx, auth);
      if (projectId === null) {
        input(); // projectId がなければ入力の検査で 400（検査が通ってしまう形は起きない）
        throw new AppError('NOT_FOUND');
      }
      const project = await accessibleProject(tx, auth, projectId); // メンバーでなければ 404
      if (project.isArchived) throw new AppError('PROJECT_ARCHIVED');
      const body = input();

      // 省略した状態は先頭の状態（REQ-016）。
      const statusId =
        body.statusId ??
        (
          await tx.status.findFirst({
            where: { deletedAt: null },
            orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
            select: { id: true },
          })
        )?.id;
      if (statusId === undefined) throw new Error('有効な状態がありません');

      const values: TaskValues = {
        name: body.name,
        statusId,
        statusName: '',
        processId: body.processId ?? null,
        processName: null,
        plannedStartDate: body.plannedStartDate ?? null,
        plannedEndDate: body.plannedEndDate ?? null,
        plannedHours: body.plannedHours ?? null,
        actualHours: body.actualHours ?? null,
        plannedAssigneeId: body.plannedAssigneeId ?? null,
        actualAssigneeId: body.actualAssigneeId ?? null,
        actualStartAt: body.actualStartAt ?? null,
        actualEndAt: body.actualEndAt ?? null,
        progress: body.progress ?? 0, // 完了扱いの状態で登録しても自動では 100 にならない（データ編 J-5）
        memo: body.memo ?? null,
      };
      await checkReferences(
        tx,
        projectId,
        {
          statusId,
          processId: values.processId,
          plannedAssigneeId: values.plannedAssigneeId,
          actualAssigneeId: values.actualAssigneeId,
        },
        orderErrors(values),
      );

      // 移動先の列の末尾（REQ-029）。
      const sortKey = await placeInColumn(tx, { statusId, selfId: null, anchor: { kind: 'end' } });
      if (sortKey === null) throw new Error('順序キーを決められませんでした');
      const created = await tx.task.create({
        data: {
          projectId,
          ...columnsOf(values),
          sortKey,
          createdById: auth.user.id,
          updatedById: auth.user.id,
          createdAt: now,
          updatedAt: now,
        },
        select: TASK_SELECT,
      });
      await recordHistory(tx, {
        batchId: newBatchId(),
        actorId: auth.user.id,
        rows: [
          {
            entityType: 'task',
            entityId: created.id,
            projectId,
            operation: 'create',
            newValue: created.name,
          },
        ],
      });
      return created;
    });
    return reply.code(201).header('location', `/api/v1/tasks/${row.id}`).send(toTaskDto(row));
  });

  // ---------- #35 GET /tasks/{id} ----------
  app.get('/tasks/:id', { config: { policy: policyFor(35) } }, async (req): Promise<Task> => {
    const auth = authOf(req);
    const row = await prisma.task.findFirst({
      where: { id: uuidParam(req, 'id'), deletedAt: null, ...scopeWhere(auth) },
      select: TASK_SELECT,
    });
    if (row === null) throw new AppError('NOT_FOUND'); // 削除済み・参照できないものは 404
    return toTaskDto(row);
  });

  // ---------- #36 PATCH /tasks/{id} ----------
  app.patch('/tasks/:id', { config: { policy: policyFor(36) } }, async (req): Promise<Task> => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const input = deferInput(updateTaskRequestSchema, req.body ?? {});
    const now = s.now();
    return s.writeTx(async (tx) => {
      await assertActorStillWriter(tx, auth);
      // すべての書き込みは直列化のロックの中なので、行ロック（FOR UPDATE）は要らない（データ編 2.7(3)）。
      const row = await taskForWrite(tx, auth, id); // メンバーでなければ 404
      if (row.project.isArchived) throw new AppError('PROJECT_ARCHIVED');
      const body = input();
      if (row.deletedAt !== null || row.version !== body.version) throw taskConflict(row);

      const before = taskValuesOf(row);
      const next: TaskValues = { ...before };
      if (body.name !== undefined) next.name = body.name;
      if (body.statusId !== undefined) next.statusId = body.statusId;
      if (body.processId !== undefined) next.processId = body.processId;
      if (body.plannedStartDate !== undefined) next.plannedStartDate = body.plannedStartDate;
      if (body.plannedEndDate !== undefined) next.plannedEndDate = body.plannedEndDate;
      if (body.plannedHours !== undefined) next.plannedHours = body.plannedHours;
      if (body.actualHours !== undefined) next.actualHours = body.actualHours;
      if (body.plannedAssigneeId !== undefined) next.plannedAssigneeId = body.plannedAssigneeId;
      if (body.actualAssigneeId !== undefined) next.actualAssigneeId = body.actualAssigneeId;
      if (body.actualStartAt !== undefined) next.actualStartAt = body.actualStartAt;
      if (body.actualEndAt !== undefined) next.actualEndAt = body.actualEndAt;
      if (body.progress !== undefined) next.progress = body.progress;
      if (body.memo !== undefined) next.memo = body.memo;

      // 参照先は「値を変えるときだけ」検査する（後でメンバーから外れた担当者の既存の値は保つ。データ編 2.2.11）。
      const refs = await checkReferences(
        tx,
        row.projectId,
        {
          statusId: next.statusId !== before.statusId ? next.statusId : undefined,
          processId: next.processId !== before.processId ? next.processId : undefined,
          plannedAssigneeId:
            next.plannedAssigneeId !== before.plannedAssigneeId
              ? next.plannedAssigneeId
              : undefined,
          actualAssigneeId:
            next.actualAssigneeId !== before.actualAssigneeId ? next.actualAssigneeId : undefined,
        },
        orderErrors(next), // 片方だけ送られた日付・日時も、保存済みの値と合わせて前後を確かめる
      );
      if (refs.status !== null) {
        next.statusName = refs.status.name;
        // 状態が完了扱いへ変わったら、要求の progress に関わらず 100（REQ-019。更新のときだけ）。
        if (refs.status.isDone) next.progress = 100;
      }
      if (next.processId !== before.processId) next.processName = refs.processName;

      const changes = diffTask(before, next);
      if (changes.length === 0) return toTaskDto(row); // 変更なしは版を進めない（B-41 と同じ）

      // 状態が変わるときは、移動先の列の末尾（データ編 2.9）。
      let sortKey = row.sortKey;
      if (next.statusId !== before.statusId) {
        const key = await placeInColumn(tx, {
          statusId: next.statusId,
          selfId: id,
          anchor: { kind: 'end' },
        });
        if (key === null) throw new Error('順序キーを決められませんでした');
        sortKey = key;
      }

      const updated = await tx.task.updateMany({
        where: { id, version: body.version, deletedAt: null },
        data: {
          ...columnsOf(next),
          sortKey,
          version: { increment: 1 },
          updatedAt: now,
          updatedById: auth.user.id,
        },
      });
      if (updated.count === 0) throw await conflictAfterLostUpdate(tx, id);
      await recordHistory(tx, {
        batchId: newBatchId(),
        actorId: auth.user.id,
        rows: updateHistoryRows({ taskId: id, projectId: row.projectId, changes }),
      });
      return toTaskDto(await tx.task.findUniqueOrThrow({ where: { id }, select: TASK_SELECT }));
    });
  });

  // ---------- #37 POST /tasks/{id}/move ----------
  app.post('/tasks/:id/move', { config: { policy: policyFor(37) } }, async (req): Promise<Task> => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const input = deferInput(moveTaskRequestSchema, req.body ?? {});
    const now = s.now();
    return s.writeTx(async (tx) => {
      await assertActorStillWriter(tx, auth);
      const row = await taskForWrite(tx, auth, id);
      if (row.project.isArchived) throw new AppError('PROJECT_ARCHIVED');
      const body = input();
      if (row.deletedAt !== null || row.version !== body.version) throw taskConflict(row);

      const status = await tx.status.findFirst({
        where: { id: body.statusId, deletedAt: null },
        select: { id: true, name: true, isDone: true },
      });
      if (status === null) {
        throw validationErrors([fieldError('statusId', 'INVALID_REFERENCE')]);
      }

      // 前後のカード：利用者が参照できる範囲の、移動先の列にあるものだけ。範囲外・列にない・削除済みは、すべて同じ
      // 409 POSITION_STALE（NOT_FOUND との違いで、見えないタスクの存在を推測させない。SEC-021）。
      const neighbor = async (neighborId: string | undefined) => {
        if (neighborId === undefined) return null;
        const found = await tx.task.findFirst({
          where: {
            id: neighborId,
            NOT: { id },
            statusId: status.id,
            deletedAt: null,
            ...scopeWhere(auth),
          },
          select: { id: true, sortKey: true },
        });
        if (found === null) throw new AppError('POSITION_STALE');
        return { id: found.id, key: found.sortKey };
      };
      const after = await neighbor(body.afterTaskId);
      const before = await neighbor(body.beforeTaskId);
      if (after !== null && before !== null) {
        // 両方あるとき、直前が直後より前（並び `(sort_key, id)`）でなければ順序が合わない。
        const ordered =
          after.key < before.key || (after.key === before.key && after.id < before.id);
        if (!ordered) throw new AppError('POSITION_STALE');
      }
      // 直前があればその下、直後だけならその上、どちらもなければ列の末尾。
      const anchor: Anchor =
        after !== null
          ? { kind: 'after', ...after, ...(before === null ? {} : { before }) }
          : before !== null
            ? { kind: 'before', ...before }
            : { kind: 'end' };

      const statusChanged = status.id !== row.statusId;
      const key = await placeInColumn(tx, {
        statusId: status.id,
        selfId: id,
        anchor,
        currentKey: statusChanged ? undefined : row.sortKey,
        visibleTo: auth.user.role === 'admin' ? undefined : auth.user.id,
      });
      if (key === null) return toTaskDto(row); // すでにその位置：変更なし（版を進めない）

      // 状態が変わるときは PATCH と同じ規則（完了扱いなら進捗率 100。履歴は状態〔と進捗率〕）。
      const beforeValues = taskValuesOf(row);
      const next: TaskValues = {
        ...beforeValues,
        statusId: status.id,
        statusName: status.name,
        progress: statusChanged && status.isDone ? 100 : row.progress,
      };
      const changes = diffTask(beforeValues, next);

      const updated = await tx.task.updateMany({
        where: { id, version: body.version, deletedAt: null },
        data: {
          statusId: status.id,
          progress: next.progress,
          sortKey: key,
          version: { increment: 1 },
          updatedAt: now,
          updatedById: auth.user.id,
        },
      });
      if (updated.count === 0) throw await conflictAfterLostUpdate(tx, id);
      // 並び順だけの変更は履歴に残さない（Q-09 暫定）。
      await recordHistory(tx, {
        batchId: newBatchId(),
        actorId: auth.user.id,
        rows: updateHistoryRows({ taskId: id, projectId: row.projectId, changes }),
      });
      return toTaskDto(await tx.task.findUniqueOrThrow({ where: { id }, select: TASK_SELECT }));
    });
  });

  // ---------- #38 DELETE /tasks/{id}?version= ----------
  app.delete('/tasks/:id', { config: { policy: policyFor(38) } }, async (req, reply) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const input = deferInput(deleteQuerySchema, req.query ?? {});
    const now = s.now();
    await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const row = await taskForWrite(tx, auth, id);
      if (row.project.isArchived) throw new AppError('PROJECT_ARCHIVED');
      const query = input();
      // すでに削除済みも 409（conflict.deleted = true）。
      if (row.deletedAt !== null || row.version !== query.version) throw taskConflict(row);
      const deleted = await tx.task.updateMany({
        where: { id, version: query.version, deletedAt: null },
        data: {
          deletedAt: now,
          deletedById: auth.user.id,
          version: { increment: 1 },
          updatedAt: now,
          updatedById: auth.user.id,
        },
      });
      if (deleted.count === 0) throw await conflictAfterLostUpdate(tx, id);
      await recordHistory(tx, {
        batchId: newBatchId(),
        actorId: auth.user.id,
        rows: [
          {
            entityType: 'task',
            entityId: id,
            projectId: row.projectId,
            operation: 'delete',
            oldValue: row.name,
          },
        ],
      });
    });
    return reply.code(204).send();
  });

  // ---------- #33 GET /tasks ----------
  app.get(
    '/tasks',
    { config: { policy: policyFor(33) } },
    async (req): Promise<TaskListResponse> => {
      const auth = authOf(req);
      const { sort, limit, offset, ...filter } = parseInput(listTasksQuerySchema, req.query ?? {});
      await assertProjectsAccessible(prisma, auth, filter.projectId);
      const today = todayInJst(s.now());
      const dueSoonDays = await readDueSoonDays(prisma);
      const query = buildTaskQuery({
        filter,
        sort,
        viewer: { id: auth.user.id, role: auth.user.role },
        today,
        dueSoonDays,
      });
      // 変更番号（DES-061）は、データを読むより前に、同じ時点の中で読む。
      const { cursor, total, rows } = await readSnapshot(async (tx) => {
        const cursor = await readCursor(tx);
        const total = await countTasks(tx, query);
        const ids = await selectTaskIds(tx, query, { limit, offset });
        const rows = await loadInOrder(ids, (chunk) =>
          tx.task.findMany({ where: { id: { in: chunk } }, select: LIST_SELECT }),
        );
        return { cursor, total, rows };
      });
      return {
        items: rows.map((r, i) => toTaskListItem(r, offset + i + 1)),
        total,
        limit,
        offset,
        cursor,
        today,
        dueSoonDays,
      };
    },
  );

  // ---------- #41 GET /views/kanban ----------
  app.get(
    '/views/kanban',
    { config: { policy: policyFor(41) } },
    async (req): Promise<KanbanResponse> => {
      const auth = authOf(req);
      const filter = parseInput(kanbanQuerySchema, req.query ?? {});
      await assertProjectsAccessible(prisma, auth, filter.projectId);
      const today = todayInJst(s.now());
      const dueSoonDays = await readDueSoonDays(prisma);
      const query = buildTaskQuery({
        filter,
        viewer: { id: auth.user.id, role: auth.user.role },
        today,
        dueSoonDays,
      });
      const { cursor, statuses, rows } = await readSnapshot(async (tx) => {
        const cursor = await readCursor(tx);
        const statuses = await tx.status.findMany({
          where: { deletedAt: null },
          select: { id: true, name: true, isDone: true, sortOrder: true },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        });
        const ids = await selectKanbanTaskIds(tx, query);
        // 列内の並び（sort_key, id）のまま
        const rows = await loadInOrder(ids, (chunk) =>
          tx.task.findMany({ where: { id: { in: chunk } }, select: CARD_SELECT }),
        );
        return { cursor, statuses, rows };
      });
      const cardsByStatus = new Map<string, ReturnType<typeof toKanbanCard>[]>();
      for (const r of rows) {
        const list = cardsByStatus.get(r.statusId) ?? [];
        list.push(toKanbanCard(r));
        cardsByStatus.set(r.statusId, list);
      }
      return {
        cursor,
        today,
        dueSoonDays,
        // 状態の設定順に全列（0件の列を含む。REQ-026）。count は絞り込み後のカードの数。
        columns: statuses.map((st) => {
          const cards = cardsByStatus.get(st.id) ?? [];
          return { status: st, count: cards.length, cards };
        }),
      };
    },
  );
}
