/**
 * 工程 API（API 4.3 #28〜#32）の結合試験。変更履歴（entity_type = process）・所属タスクの移動を含む。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processListResponseSchema, processSchema } from '@app/shared';
import { createTestApp, type TestApp } from '../test-support/db-app.js';
import {
  api,
  expectProblem,
  newAdmin,
  newUser,
  uniqueName,
  type Actor,
} from '../test-support/api.js';

let t: TestApp;
let admin: Actor;
let member: Actor;
let categoryId: string;
let statusId: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
  statusId = (await t.owner.status.findFirstOrThrow({ where: { deletedAt: null } })).id;
});
afterAll(async () => {
  await t.owner.task.deleteMany({ where: { createdById: admin.user.id } }); // 状態の削除の試験を妨げない
  await t.close();
});

async function newProject(): Promise<string> {
  const r = await api(t, 'POST', '/projects', admin.l, { name: uniqueName('工程用'), categoryId });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

async function newProcess(projectId: string, name = uniqueName('工程')) {
  const r = await api(t, 'POST', `/projects/${projectId}/processes`, admin.l, { name });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return processSchema.parse(r.body);
}

const historyOf = (entityId: string) =>
  t.owner.changeHistory.findMany({ where: { entityId }, orderBy: { id: 'asc' } });

async function newTask(projectId: string, processId: string | null, extra: object = {}) {
  return t.owner.task.create({
    data: {
      projectId,
      processId,
      name: 'T',
      statusId,
      sortKey: 'a0',
      createdById: admin.user.id,
      updatedById: admin.user.id,
      ...extra,
    },
  });
}

describe('#29 POST /projects/{id}/processes・#28 GET', () => {
  it('末尾に追加される（sortOrder が 1, 2, 3）。変更履歴に create が残る。一覧は sortOrder 順', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    const b = await newProcess(pid, 'B');
    const c = await newProcess(pid, 'C');
    expect([a.sortOrder, b.sortOrder, c.sortOrder]).toEqual([1, 2, 3]);
    expect(a).toMatchObject({ projectId: pid, version: 1, lastUpdatedBy: { id: admin.user.id } });

    const h = await historyOf(a.id);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({
      entityType: 'process',
      operation: 'create',
      fieldName: null,
      oldValue: null,
      newValue: 'A',
      projectId: pid,
      actorId: admin.user.id,
    });

    const list = processListResponseSchema.parse(
      (await api(t, 'GET', `/projects/${pid}/processes`, admin.l)).body,
    );
    expect(list.items.map((p) => p.name)).toEqual(['A', 'B', 'C']);
  });

  it('名前：100文字は可、101文字・空は 400。親の工程を指す項目は受け付けない（UNKNOWN_FIELD）', async () => {
    const pid = await newProject();
    expect(
      (await api(t, 'POST', `/projects/${pid}/processes`, admin.l, { name: 'あ'.repeat(100) }))
        .status,
    ).toBe(201);
    const long = await api(t, 'POST', `/projects/${pid}/processes`, admin.l, {
      name: 'あ'.repeat(101),
    });
    expectProblem(long, 400, 'VALIDATION_FAILED');
    expect(long.body.errors[0]).toMatchObject({ field: 'name', code: 'TOO_LONG' });
    expect(
      (await api(t, 'POST', `/projects/${pid}/processes`, admin.l, { name: '' })).body.errors[0]
        .code,
    ).toBe('REQUIRED');
    const parent = await api(t, 'POST', `/projects/${pid}/processes`, admin.l, {
      name: 'x',
      parentId: pid,
    });
    expect(parent.body.errors[0]).toMatchObject({ field: 'parentId', code: 'UNKNOWN_FIELD' });
    // 改行は1行の項目では不可
    expect(
      (await api(t, 'POST', `/projects/${pid}/processes`, admin.l, { name: 'a\nb' })).body.errors[0]
        .code,
    ).toBe('INVALID_FORMAT');
  });

  it('同じプロジェクトの同名は 409 DUPLICATE_VALUE。別のプロジェクトの同名・削除済みの名前の再利用は可。同時の登録は1件だけ', async () => {
    const p1 = await newProject();
    const p2 = await newProject();
    const a = await newProcess(p1, '設計');
    expectProblem(
      await api(t, 'POST', `/projects/${p1}/processes`, admin.l, { name: '設計' }),
      409,
      'DUPLICATE_VALUE',
    );
    await newProcess(p2, '設計');
    await api(t, 'DELETE', `/processes/${a.id}?version=1`, admin.l);
    await newProcess(p1, '設計'); // 論理削除済みの名前は再利用できる

    const rs = await Promise.all(
      Array.from({ length: 4 }, () =>
        api(t, 'POST', `/projects/${p1}/processes`, admin.l, { name: '同時' }),
      ),
    );
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.body?.code === 'DUPLICATE_VALUE')).toHaveLength(3);
  });

  it('メンバーは一覧を読める。メンバーでなければ 404。アーカイブ中の登録は 409 PROJECT_ARCHIVED。存在しないプロジェクトは 404', async () => {
    const pid = await newProject();
    await newProcess(pid, 'A');
    expectProblem(await api(t, 'GET', `/projects/${pid}/processes`, member.l), 404, 'NOT_FOUND');
    await api(t, 'POST', `/projects/${pid}/members`, admin.l, { userId: member.user.id });
    const r = await api(t, 'GET', `/projects/${pid}/processes`, member.l);
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(1);

    await api(t, 'POST', `/projects/${pid}/archive`, admin.l, { version: 1 });
    expect((await api(t, 'GET', `/projects/${pid}/processes`, member.l)).status).toBe(200); // 読み取りは可
    expectProblem(
      await api(t, 'POST', `/projects/${pid}/processes`, admin.l, { name: 'B' }),
      409,
      'PROJECT_ARCHIVED',
    );
    expectProblem(
      await api(t, 'POST', '/projects/00000000-0000-4000-8000-000000000000/processes', admin.l, {
        name: 'B',
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('#30 PUT /projects/{id}/processes/order', () => {
  it('並べ替えると、番号が変わった行だけ版が上がる。履歴には残さない', async () => {
    const pid = await newProject();
    const [a, b, c] = [
      await newProcess(pid, 'A'),
      await newProcess(pid, 'B'),
      await newProcess(pid, 'C'),
    ] as const;
    const r = await api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, {
      items: [
        { id: a.id, version: 1 },
        { id: c.id, version: 1 },
        { id: b.id, version: 1 },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const items = processListResponseSchema.parse(r.body).items;
    expect(items.map((p) => [p.name, p.sortOrder, p.version])).toEqual([
      ['A', 1, 1], // 変わらない行は版も変わらない
      ['C', 2, 2],
      ['B', 3, 2],
    ]);
    expect((await historyOf(c.id)).map((h) => h.operation)).toEqual(['create']); // 並べ替えは記録しない
    const list = (await api(t, 'GET', `/projects/${pid}/processes`, admin.l)).body.items;
    expect(list.map((p: { name: string }) => p.name)).toEqual(['A', 'C', 'B']);
  });

  it('全件でない・重複・他のプロジェクトの工程・削除済みを含む → 400 ORDER_MISMATCH（items）', async () => {
    const pid = await newProject();
    const other = await newProject();
    const a = await newProcess(pid, 'A');
    const b = await newProcess(pid, 'B');
    const x = await newProcess(other, 'X');
    const gone = await newProcess(pid, 'G');
    await api(t, 'DELETE', `/processes/${gone.id}?version=1`, admin.l);

    const cases: unknown[][] = [
      [{ id: a.id, version: 1 }], // 不足
      [
        { id: a.id, version: 1 },
        { id: b.id, version: 1 },
        { id: a.id, version: 1 },
      ], // 重複
      [
        { id: a.id, version: 1 },
        { id: x.id, version: 1 },
      ], // 他のプロジェクト
      [
        { id: a.id, version: 1 },
        { id: b.id, version: 1 },
        { id: gone.id, version: 2 },
      ], // 削除済み
      [],
    ];
    for (const items of cases) {
      const r = await api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, { items });
      expectProblem(r, 400, 'VALIDATION_FAILED');
      expect(r.body.errors[0]).toMatchObject({ field: 'items', code: 'ORDER_MISMATCH' });
    }
    // 並べ替えが拒否されても何も変わらない
    const list = (await api(t, 'GET', `/projects/${pid}/processes`, admin.l)).body.items;
    expect(list.map((p: { sortOrder: number }) => p.sortOrder)).toEqual([1, 2]);
  });

  it('版が違えば 409 VERSION_CONFLICT で何も変えない。入力の形の誤りは 400。アーカイブ中は 409 PROJECT_ARCHIVED', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    const b = await newProcess(pid, 'B');
    const r = await api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, {
      items: [
        { id: b.id, version: 5 },
        { id: a.id, version: 1 },
      ],
    });
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({ resource: 'process', id: b.id, currentVersion: 1 });
    expect((await api(t, 'GET', `/projects/${pid}/processes`, admin.l)).body.items[0].name).toBe(
      'A',
    );

    expectProblem(
      await api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, {}),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, {
        items: [{ id: 'x', version: 'a' }],
      }),
      400,
      'VALIDATION_FAILED',
    );
    await api(t, 'POST', `/projects/${pid}/archive`, admin.l, { version: 1 });
    expectProblem(
      await api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, { items: [] }),
      409,
      'PROJECT_ARCHIVED',
    );
  });

  it('同時の並べ替えは、同じ版を前提にした片方だけが成功する', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    const b = await newProcess(pid, 'B');
    const body = (first: string, second: string) => ({
      items: [
        { id: first, version: 1 },
        { id: second, version: 1 },
      ],
    });
    const rs = await Promise.all([
      api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, body(b.id, a.id)),
      api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, body(b.id, a.id)),
      api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, body(b.id, a.id)),
    ]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409 && r.body.code === 'VERSION_CONFLICT')).toHaveLength(
      2,
    );
  });
});

describe('#31 PATCH /processes/{id}', () => {
  it('名前を変更でき、変更履歴に update（項目 name・変更前後）が残る', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, '旧名');
    const r = await api(t, 'PATCH', `/processes/${a.id}`, admin.l, { version: 1, name: '新名' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ name: '新名', version: 2 });
    const h = await historyOf(a.id);
    expect(h[1]).toMatchObject({
      operation: 'update',
      fieldName: 'name',
      oldValue: '旧名',
      newValue: '新名',
      projectId: pid,
    });
  });

  it('同じ名前なら版を進めず履歴も残さない。重複は 409 DUPLICATE_VALUE。版の違いは 409。空は 400', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    const b = await newProcess(pid, 'B');
    const same = await api(t, 'PATCH', `/processes/${a.id}`, admin.l, { version: 1, name: 'A' });
    expect(same.status).toBe(200);
    expect(same.body.version).toBe(1);
    expect(await historyOf(a.id)).toHaveLength(1);

    expectProblem(
      await api(t, 'PATCH', `/processes/${b.id}`, admin.l, { version: 1, name: 'A' }),
      409,
      'DUPLICATE_VALUE',
    );
    const conflict = await api(t, 'PATCH', `/processes/${b.id}`, admin.l, {
      version: 9,
      name: 'Z',
    });
    expectProblem(conflict, 409, 'VERSION_CONFLICT');
    expect(conflict.body.conflict.current).toMatchObject({ name: 'B', version: 1 });
    expectProblem(
      await api(t, 'PATCH', `/processes/${b.id}`, admin.l, { version: 1, name: '' }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await api(t, 'PATCH', `/processes/${b.id}`, admin.l, { name: 'Z' }),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('削除済みは 409（conflict.deleted = true）。存在しない・不正な ID は 404。アーカイブ中は 409 PROJECT_ARCHIVED', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    const b = await newProcess(pid, 'B');
    await api(t, 'DELETE', `/processes/${a.id}?version=1`, admin.l);
    const r = await api(t, 'PATCH', `/processes/${a.id}`, admin.l, { version: 2, name: 'Z' });
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({ deleted: true, current: null });
    expectProblem(
      await api(t, 'PATCH', '/processes/00000000-0000-4000-8000-000000000000', admin.l, {
        version: 1,
        name: 'x',
      }),
      404,
      'NOT_FOUND',
    );
    expectProblem(
      await api(t, 'PATCH', '/processes/abc', admin.l, { version: 1, name: 'x' }),
      404,
      'NOT_FOUND',
    );
    await api(t, 'POST', `/projects/${pid}/archive`, admin.l, { version: 1 });
    expectProblem(
      await api(t, 'PATCH', `/processes/${b.id}`, admin.l, { version: 1, name: 'Q' }),
      409,
      'PROJECT_ARCHIVED',
    );
  });
});

describe('#32 DELETE /processes/{id}', () => {
  it('所属タスクがなければ論理削除（204）。履歴に delete。一覧から消え、版は上がる', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    const r = await api(t, 'DELETE', `/processes/${a.id}?version=1`, admin.l);
    expect(r.status).toBe(204);
    const row = await t.owner.process.findUniqueOrThrow({ where: { id: a.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.version).toBe(2);
    expect((await historyOf(a.id)).at(-1)).toMatchObject({
      operation: 'delete',
      oldValue: 'A',
      newValue: null,
    });
    expect((await api(t, 'GET', `/projects/${pid}/processes`, admin.l)).body.items).toHaveLength(0);
  });

  it('所属タスクがあれば 409 PROCESS_HAS_TASKS（taskCount）。削除済みタスクは数えない。何も変えない', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    await newTask(pid, a.id);
    await newTask(pid, a.id);
    await newTask(pid, a.id, { deletedAt: new Date(), deletedById: admin.user.id });
    const r = await api(t, 'DELETE', `/processes/${a.id}?version=1`, admin.l);
    expectProblem(r, 409, 'PROCESS_HAS_TASKS');
    expect(r.body.taskCount).toBe(2);
    expect((await t.owner.process.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).toBeNull();
    // false の明示でも同じ
    expectProblem(
      await api(t, 'DELETE', `/processes/${a.id}?version=1&moveTasksToNone=false`, admin.l),
      409,
      'PROCESS_HAS_TASKS',
    );
  });

  it('moveTasksToNone=true なら所属タスクを工程なしにして削除。タスクごとの履歴が同じ batch_id で残る', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, '移す工程');
    const t1 = await newTask(pid, a.id);
    const t2 = await newTask(pid, a.id);
    const deleted = await newTask(pid, a.id, { deletedAt: new Date(), deletedById: admin.user.id });
    const r = await api(t, 'DELETE', `/processes/${a.id}?version=1&moveTasksToNone=true`, admin.l);
    expect(r.status, JSON.stringify(r.body)).toBe(204);

    for (const task of [t1, t2]) {
      const row = await t.owner.task.findUniqueOrThrow({ where: { id: task.id } });
      expect(row.processId).toBeNull();
      expect(row.version).toBe(2);
      expect(row.updatedById).toBe(admin.user.id);
      const h = await historyOf(task.id);
      expect(h).toHaveLength(1);
      expect(h[0]).toMatchObject({
        entityType: 'task',
        operation: 'update',
        fieldName: 'process',
        oldValue: '移す工程',
        newValue: null,
        projectId: pid,
        actorId: admin.user.id,
      });
    }
    // 削除済みのタスクには触れない
    const untouched = await t.owner.task.findUniqueOrThrow({ where: { id: deleted.id } });
    expect(untouched.processId).toBe(a.id);
    expect(untouched.version).toBe(1);
    // 工程自身の delete と同じ batch_id
    const processDelete = (await historyOf(a.id)).at(-1);
    const taskBatch = (await historyOf(t1.id))[0]?.batchId;
    expect(processDelete?.operation).toBe('delete');
    expect(processDelete?.batchId).toBe(taskBatch);
  });

  it('クエリの検査：version は必須・整数、moveTasksToNone は true／false、未知のクエリは 400', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    for (const q of [
      '',
      '?version=abc',
      '?version=0',
      '?version=1&moveTasksToNone=yes',
      '?version=1&x=1',
    ]) {
      expectProblem(
        await api(t, 'DELETE', `/processes/${a.id}${q}`, admin.l),
        400,
        'VALIDATION_FAILED',
      );
    }
    expect((await t.owner.process.findUniqueOrThrow({ where: { id: a.id } })).deletedAt).toBeNull();
  });

  it('版の違い・削除済みの再削除は 409 VERSION_CONFLICT。存在しない ID は 404。アーカイブ中は 409 PROJECT_ARCHIVED', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    const b = await newProcess(pid, 'B');
    expectProblem(
      await api(t, 'DELETE', `/processes/${a.id}?version=3`, admin.l),
      409,
      'VERSION_CONFLICT',
    );
    expect((await api(t, 'DELETE', `/processes/${a.id}?version=1`, admin.l)).status).toBe(204);
    const again = await api(t, 'DELETE', `/processes/${a.id}?version=2`, admin.l);
    expectProblem(again, 409, 'VERSION_CONFLICT');
    expect(again.body.conflict.deleted).toBe(true);
    expectProblem(
      await api(t, 'DELETE', '/processes/00000000-0000-4000-8000-000000000000?version=1', admin.l),
      404,
      'NOT_FOUND',
    );
    await api(t, 'POST', `/projects/${pid}/archive`, admin.l, { version: 1 });
    expectProblem(
      await api(t, 'DELETE', `/processes/${b.id}?version=1`, admin.l),
      409,
      'PROJECT_ARCHIVED',
    );
  });
});

describe('#28 の taskCount（API v0.8）', () => {
  it('各工程に、削除されていないタスクの数が付く。タスクのない工程・工程なしのタスクは 0 と数えない。並べ替えの応答にも付く', async () => {
    const pid = await newProject();
    const a = await newProcess(pid, 'A');
    const b = await newProcess(pid, 'B');
    await newTask(pid, a.id);
    await newTask(pid, a.id);
    await newTask(pid, a.id, { deletedAt: new Date(), deletedById: admin.user.id });
    await newTask(pid, null);
    const r = await api(t, 'GET', `/projects/${pid}/processes`, admin.l);
    const list = processListResponseSchema.parse(r.body);
    expect(list.items.map((p) => [p.name, p.taskCount])).toEqual([
      ['A', 2],
      ['B', 0],
    ]);
    const ordered = await api(t, 'PUT', `/projects/${pid}/processes/order`, admin.l, {
      items: [b, a].map((p) => ({ id: p.id, version: p.version })),
    });
    expect(processListResponseSchema.parse(ordered.body).items.map((p) => p.taskCount)).toEqual([
      0, 2,
    ]);
    // メンバーでも読める（自分のプロジェクトのタスクの件数）
    await api(t, 'POST', `/projects/${pid}/members`, admin.l, { userId: member.user.id });
    const m = await api(t, 'GET', `/projects/${pid}/processes`, member.l);
    expect(processListResponseSchema.parse(m.body).items[1]?.taskCount).toBe(2);
  });
});
