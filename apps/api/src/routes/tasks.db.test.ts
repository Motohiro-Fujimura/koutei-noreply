/**
 * タスク API（#33〜#38・#41。DES-057・058）の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 実行：pnpm --filter @app/api test:db
 * 試験が作ったタスクは、自分のプロジェクトのものだけを後始末で消す（他のファイルの試験の行に触れない。B-60）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUser, type TestApp, createTestApp } from '../test-support/db-app.js';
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
let viewer: Actor;
let outsider: Actor;
/** 状態（設定順）。0 は先頭、done は完了扱い。 */
let statuses: { id: string; name: string; isDone: boolean }[];
let doneStatus: { id: string; name: string; isDone: boolean };
const projectIds: string[] = [];
const NO_SUCH = '00000000-0000-4000-8000-000000000000';

beforeAll(async () => {
  t = await createTestApp();
  // 前回の試験が途中で落ちて残った、試験専用の状態（名前が「試験状態」で始まる）とそのタスクを消す（RV3-023）。
  // 残ると dev の DB の SCR-15・かんばんの列に出てしまう。
  const leftovers = await t.owner.status.findMany({
    where: { name: { startsWith: '試験状態' } },
    select: { id: true },
  });
  if (leftovers.length > 0) {
    const ids = leftovers.map((s) => s.id);
    await t.owner.task.deleteMany({ where: { statusId: { in: ids } } });
    await t.owner.status.deleteMany({ where: { id: { in: ids } } });
  }
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  viewer = await newUser(t, 'viewer');
  outsider = await newUser(t, 'member');
  statuses = (
    await t.owner.status.findMany({
      where: { deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, isDone: true },
    })
  ).map((s) => s);
  // 前提が崩れたときに、黙って別の意味になる（undefined は先頭の状態）のを防ぐ（RV3-012）。
  expect(statuses.length, '状態が3つ以上ある').toBeGreaterThanOrEqual(3);
  const done = statuses.find((s) => s.isDone);
  expect(done, '完了扱いの状態がある').toBeDefined();
  doneStatus = done!;
});

afterAll(async () => {
  // 自分のプロジェクトのタスクだけを消す（プロジェクト・利用者・履歴は残す。履歴は追記専用）。
  await t.owner.task.deleteMany({ where: { projectId: { in: projectIds } } });
  await t.close();
});

/** 新しいプロジェクト（担当者・閲覧者がメンバー）。 */
async function newProject(opts: { members?: boolean } = {}): Promise<string> {
  const categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
  const r = await api(t, 'POST', '/projects', admin.l, {
    name: uniqueName('タスク試験'),
    categoryId,
  });
  expect(r.status).toBe(201);
  const id = r.body.id as string;
  projectIds.push(id);
  if (opts.members !== false) {
    for (const u of [member, viewer]) {
      const m = await api(t, 'POST', `/projects/${id}/members`, admin.l, { userId: u.user.id });
      expect([200, 201]).toContain(m.status);
    }
  }
  return id;
}

/** 管理者としてタスクを登録する（検査の対象でない準備）。 */
async function mk(projectId: string, extra: Record<string, unknown> = {}) {
  const r = await api(t, 'POST', '/tasks', admin.l, {
    projectId,
    name: uniqueName('T'),
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

const history = (taskId: string) =>
  t.owner.changeHistory.findMany({ where: { entityId: taskId }, orderBy: { id: 'asc' } });

const idsOf = (items: { id: string }[]): string[] => items.map((i) => i.id);

describe('#34 POST /tasks（登録）', () => {
  it('最小の登録：先頭の状態・進捗率0・版1。Location ヘッダーと Task の形（no はない）', async () => {
    const projectId = await newProject();
    const r = await api(t, 'POST', '/tasks', member.l, { projectId, name: '  最初のタスク  ' });
    expect(r.status).toBe(201);
    expect(r.headers['location']).toBe(`/api/v1/tasks/${r.body.id}`);
    expect(r.body).toMatchObject({
      name: '最初のタスク', // 前後の空白は除く
      status: { id: statuses[0]?.id, name: statuses[0]?.name },
      progress: 0,
      version: 1,
      process: null,
      plannedStartDate: null,
      plannedHours: null,
      hoursVariance: null,
      plannedAssignee: null,
      memo: null,
      createdBy: { id: member.user.id },
      lastUpdatedBy: { id: member.user.id },
    });
    expect(r.body.project).toMatchObject({ id: projectId, isArchived: false });
    expect(r.body.project.category).toHaveProperty('name');
    expect('no' in r.body).toBe(false);
    expect(r.body.createdAt).toMatch(/\+09:00$/);
  });

  it('全項目：工数は小数2桁の文字列、予実差異は計算、日時は日本時間、メモは改行つき（CR LF は LF）', async () => {
    const projectId = await newProject();
    const proc = await api(t, 'POST', `/projects/${projectId}/processes`, admin.l, {
      name: '設計',
    });
    const r = await api(t, 'POST', '/tasks', admin.l, {
      projectId,
      name: 'あ'.repeat(100),
      statusId: statuses[1]?.id,
      processId: proc.body.id,
      plannedStartDate: '2026-12-01',
      plannedEndDate: '2026-12-10',
      plannedHours: '8',
      actualHours: '3.5',
      plannedAssigneeId: member.user.id,
      actualAssigneeId: viewer.user.id,
      actualStartAt: '2026-12-01T00:00:00Z',
      actualEndAt: '2026-12-01T09:30:00+09:00',
      progress: 40,
      memo: '1行目\r\n2行目',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({
      plannedHours: '8.00',
      actualHours: '3.50',
      hoursVariance: '-4.50',
      plannedStartDate: '2026-12-01',
      plannedEndDate: '2026-12-10',
      actualStartAt: '2026-12-01T09:00:00+09:00',
      actualEndAt: '2026-12-01T09:30:00+09:00',
      progress: 40,
      memo: '1行目\n2行目',
      process: { id: proc.body.id, name: '設計' },
      plannedAssignee: { id: member.user.id },
      actualAssignee: { id: viewer.user.id },
    });
  });

  it('完了扱いの状態で登録しても、進捗率は自動で100にならない（データ編 J-5）', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, { statusId: doneStatus.id });
    expect(task.progress).toBe(0);
  });

  it('入力の境界値（REQ-014）：100文字・進捗0/100・工数0/999.99 は通り、101文字・-1・101・1000・0.333 は 400', async () => {
    const projectId = await newProject();
    const ok = await api(t, 'POST', '/tasks', admin.l, {
      projectId,
      name: 'x'.repeat(100),
      progress: 100,
      plannedHours: '999.99',
      actualHours: '0',
    });
    expect(ok.status).toBe(201);
    const bad = await api(t, 'POST', '/tasks', admin.l, {
      projectId,
      name: 'x'.repeat(101),
      progress: 101,
      plannedHours: '1000',
      actualHours: '0.333',
      plannedStartDate: '2026-12-02',
      plannedEndDate: '2026-12-01',
      actualStartAt: '2026-12-01T10:00:00+09:00',
      actualEndAt: '2026-12-01T09:00:00+09:00',
      memo: 'あ'.repeat(2001),
    });
    expectProblem(bad, 400, 'VALIDATION_FAILED');
    const got = (bad.body.errors as { field: string; code: string }[]).map(
      (e) => `${e.field}:${e.code}`,
    );
    expect(got.sort()).toEqual(
      [
        'name:TOO_LONG',
        'progress:OUT_OF_RANGE',
        'plannedHours:OUT_OF_RANGE',
        'actualHours:DECIMAL_SCALE',
        'plannedEndDate:DATE_ORDER',
        'actualEndAt:DATETIME_ORDER',
        'memo:TOO_LONG',
      ].sort(),
    );
  });

  it('メモは複数行の集合：双方向制御・タグ文字は INVALID_FORMAT。タスク名の改行・ゼロ幅も拒否', async () => {
    const projectId = await newProject();
    const cases: [string, string, string][] = [
      ['memo', `a${String.fromCodePoint(0x202e)}b`, 'INVALID_FORMAT'],
      ['memo', `a${String.fromCodePoint(0xe0041)}b`, 'INVALID_FORMAT'],
      ['name', 'a\nb', 'INVALID_FORMAT'],
      ['name', `a${String.fromCodePoint(0x200d)}b`, 'INVALID_FORMAT'],
      ['name', `a${String.fromCodePoint(0x3164)}b`, 'INVALID_FORMAT'],
    ];
    for (const [field, value, code] of cases) {
      const r = await api(t, 'POST', '/tasks', admin.l, { projectId, name: 'ok', [field]: value });
      expectProblem(r, 400, 'VALIDATION_FAILED');
      expect(r.body.errors[0]).toMatchObject({ field, code });
    }
    // ゼロ幅の空白はメモなら通る（複数行の集合に含まれない）
    const ok = await api(t, 'POST', '/tasks', admin.l, {
      projectId,
      name: 'ok',
      memo: `a${String.fromCodePoint(0x200b)}b`,
    });
    expect(ok.status).toBe(201);
  });

  it('未知の項目・projectId なしは 400。version は登録では指定不可', async () => {
    const projectId = await newProject();
    const r = await api(t, 'POST', '/tasks', admin.l, { projectId, name: 'x', version: 1 });
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(r.body.errors[0]).toMatchObject({ field: 'version', code: 'UNKNOWN_FIELD' });
    expectProblem(await api(t, 'POST', '/tasks', admin.l, { name: 'x' }), 400, 'VALIDATION_FAILED');
  });

  it('参照先の誤り：状態・工程・担当者（存在しない・他のプロジェクトの工程・メンバーでない・無効）', async () => {
    const projectId = await newProject();
    const other = await newProject();
    const otherProcess = await api(t, 'POST', `/projects/${other}/processes`, admin.l, {
      name: '他',
    });
    const inactive = await createUser(t, { role: 'member' });
    await api(t, 'POST', `/projects/${projectId}/members`, admin.l, { userId: inactive.id });
    await t.owner.user.update({ where: { id: inactive.id }, data: { isActive: false } });
    const r = await api(t, 'POST', '/tasks', admin.l, {
      projectId,
      name: 'x',
      statusId: NO_SUCH,
      processId: otherProcess.body.id,
      plannedAssigneeId: outsider.user.id,
      actualAssigneeId: inactive.id,
    });
    expectProblem(r, 400, 'VALIDATION_FAILED');
    const got = (r.body.errors as { field: string; code: string }[]).map(
      (e) => `${e.field}:${e.code}`,
    );
    expect(got.sort()).toEqual(
      [
        'statusId:INVALID_REFERENCE',
        'processId:INVALID_REFERENCE',
        'plannedAssigneeId:NOT_A_MEMBER',
        'actualAssigneeId:USER_INACTIVE',
      ].sort(),
    );
    const ghost = await api(t, 'POST', '/tasks', admin.l, {
      projectId,
      name: 'x',
      plannedAssigneeId: NO_SUCH,
    });
    // SEC-084：メンバーでなければ、存在しない ID も、無効なメンバー外の利用者も同じ NOT_A_MEMBER。
    expect(ghost.body.errors[0]).toMatchObject({
      field: 'plannedAssigneeId',
      code: 'NOT_A_MEMBER',
    });
    const retired = await createUser(t, { role: 'member' });
    await t.owner.user.update({ where: { id: retired.id }, data: { isActive: false } });
    const notMember = await api(t, 'POST', '/tasks', admin.l, {
      projectId,
      name: 'x',
      actualAssigneeId: retired.id,
    });
    expect(notMember.body.errors).toHaveLength(1);
    expect(notMember.body.errors[0]).toMatchObject({
      field: 'actualAssigneeId',
      code: 'NOT_A_MEMBER',
    });
  });

  it('権限：閲覧者は 403、メンバーでない担当者は 404（存在しないプロジェクトと同じ）、アーカイブ中は 409（本文が空でも）', async () => {
    const projectId = await newProject();
    expectProblem(
      await api(t, 'POST', '/tasks', viewer.l, { projectId, name: 'x' }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await api(t, 'POST', '/tasks', outsider.l, { projectId, name: 'x' }),
      404,
      'NOT_FOUND',
    );
    expectProblem(
      await api(t, 'POST', '/tasks', admin.l, { projectId: NO_SUCH, name: 'x' }),
      404,
      'NOT_FOUND',
    );
    const v = (await api(t, 'GET', `/projects/${projectId}`, admin.l)).body.version as number;
    expect(
      (await api(t, 'POST', `/projects/${projectId}/archive`, admin.l, { version: v })).status,
    ).toBe(200);
    expectProblem(
      await api(t, 'POST', '/tasks', admin.l, { projectId, name: 'x' }),
      409,
      'PROJECT_ARCHIVED',
    );
    expectProblem(await api(t, 'POST', '/tasks', member.l, { projectId }), 409, 'PROJECT_ARCHIVED');
  });

  it('同じ列の末尾に入る（登録順）。履歴は create の1行（新しい名前）', async () => {
    const projectId = await newProject();
    const a = await mk(projectId);
    const b = await mk(projectId);
    const c = await mk(projectId);
    const k = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, admin.l);
    const col = k.body.columns.find(
      (x: { status: { id: string } }) => x.status.id === statuses[0]?.id,
    );
    expect(idsOf(col.cards)).toEqual([a.id, b.id, c.id]);
    const rows = await history(a.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      operation: 'create',
      entityType: 'task',
      fieldName: null,
      newValue: a.name,
      actorId: admin.user.id,
      projectId,
    });
  });
});

describe('#35 GET /tasks/{id}', () => {
  it('詳細：memo・createdBy を含む。メンバーでない人・削除済み・存在しない ID・UUID でない ID は 404', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, { memo: 'メモ' });
    const r = await api(t, 'GET', `/tasks/${task.id}`, viewer.l);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: task.id, memo: 'メモ', createdBy: { id: admin.user.id } });
    expectProblem(await api(t, 'GET', `/tasks/${task.id}`, outsider.l), 404, 'NOT_FOUND');
    expectProblem(await api(t, 'GET', `/tasks/${NO_SUCH}`, admin.l), 404, 'NOT_FOUND');
    expectProblem(await api(t, 'GET', '/tasks/not-a-uuid', admin.l), 404, 'NOT_FOUND');
    await api(t, 'DELETE', `/tasks/${task.id}?version=1`, admin.l);
    expectProblem(await api(t, 'GET', `/tasks/${task.id}`, admin.l), 404, 'NOT_FOUND');
  });
});

describe('#36 PATCH /tasks/{id}（編集・楽観ロック）', () => {
  it('変えた項目だけが変わり、版が上がる。履歴は項目ごとに1行（同じ batch_id）', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, { plannedHours: '2' });
    const r = await api(t, 'PATCH', `/tasks/${task.id}`, member.l, {
      version: 1,
      name: '新しい名前',
      memo: '一行目\n二行目',
      plannedHours: '2.50',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      name: '新しい名前',
      memo: '一行目\n二行目',
      plannedHours: '2.50',
      version: 2,
      lastUpdatedBy: { id: member.user.id },
    });
    const rows = (await history(task.id)).filter((h) => h.operation === 'update');
    expect(rows.map((h) => [h.fieldName, h.oldValue, h.newValue])).toEqual([
      ['name', task.name, '新しい名前'],
      ['plannedHours', '2.00', '2.50'],
      ['memo', null, '一行目\n二行目'],
    ]);
    expect(new Set(rows.map((h) => h.batchId)).size).toBe(1);
    expect(rows.every((h) => h.actorId === member.user.id)).toBe(true);
  });

  it('変更なし（同じ値だけ・version だけ）は版を進めず、履歴も増えない。版の照合はする', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, { name: '固定', plannedHours: '1' });
    const same = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, {
      version: 1,
      name: '固定',
      plannedHours: '1.00',
    });
    expect(same.status).toBe(200);
    expect(same.body.version).toBe(1);
    expect((await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 1 })).body.version).toBe(
      1,
    );
    expect(await history(task.id)).toHaveLength(1); // create だけ
    expectProblem(
      await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 9 }),
      409,
      'VERSION_CONFLICT',
    );
  });

  it('null で未入力に戻せる。必須項目（name・statusId）の null は 400。projectId は指定不可', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, {
      plannedHours: '1',
      memo: 'あ',
      plannedAssigneeId: member.user.id,
    });
    const r = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, {
      version: 1,
      plannedHours: null,
      memo: null,
      plannedAssigneeId: null,
    });
    expect(r.body).toMatchObject({
      plannedHours: null,
      memo: null,
      plannedAssignee: null,
      version: 2,
    });
    for (const bad of [{ name: null }, { statusId: null }, { projectId }]) {
      const b = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 2, ...bad });
      expectProblem(b, 400, 'VALIDATION_FAILED');
    }
    const unknown = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 2, projectId });
    expect(unknown.body.errors[0]).toMatchObject({ field: 'projectId', code: 'UNKNOWN_FIELD' });
  });

  it('完了扱いの状態へ変えると、要求の progress に関わらず 100。履歴は状態と進捗率の2行', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, { progress: 30 });
    const r = await api(t, 'PATCH', `/tasks/${task.id}`, member.l, {
      version: 1,
      statusId: doneStatus.id,
      progress: 20,
    });
    expect(r.body).toMatchObject({ progress: 100, status: { id: doneStatus.id }, version: 2 });
    const rows = (await history(task.id)).filter((h) => h.operation === 'update');
    expect(rows.map((h) => [h.fieldName, h.oldValue, h.newValue])).toEqual([
      ['status', statuses[0]?.name, doneStatus.name],
      ['progress', '30', '100'],
    ]);
    expect(new Set(rows.map((h) => h.batchId)).size).toBe(1);
    // 完了扱いから戻しても進捗率は自動では変わらない
    const back = await api(t, 'PATCH', `/tasks/${task.id}`, member.l, {
      version: 2,
      statusId: statuses[0]?.id,
    });
    expect(back.body.progress).toBe(100);
  });

  it('すでに進捗率100のタスクを完了扱いにしても、進捗率の行は作らない', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, { progress: 100 });
    await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 1, statusId: doneStatus.id });
    const rows = (await history(task.id)).filter((h) => h.operation === 'update');
    expect(rows.map((h) => h.fieldName)).toEqual(['status']);
  });

  it('状態を変えると移動先の列の末尾に入る（並び順だけの履歴は作らない）', async () => {
    const projectId = await newProject();
    const a = await mk(projectId, { statusId: statuses[1]?.id });
    const b = await mk(projectId);
    const c = await mk(projectId);
    await api(t, 'PATCH', `/tasks/${c.id}`, admin.l, { version: 1, statusId: statuses[1]?.id });
    await api(t, 'PATCH', `/tasks/${b.id}`, admin.l, { version: 1, statusId: statuses[1]?.id });
    const k = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, admin.l);
    const col = k.body.columns.find(
      (x: { status: { id: string } }) => x.status.id === statuses[1]?.id,
    );
    expect(idsOf(col.cards)).toEqual([a.id, c.id, b.id]);
  });

  it('日程は保存済みの値と合わせて検査する（片方だけの変更でも DATE_ORDER・DATETIME_ORDER）', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, {
      plannedStartDate: '2026-12-05',
      actualStartAt: '2026-12-05T10:00:00+09:00',
    });
    const r = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, {
      version: 1,
      plannedEndDate: '2026-12-01',
      actualEndAt: '2026-12-05T09:00:00+09:00',
    });
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(
      r.body.errors.map((e: { field: string; code: string }) => `${e.field}:${e.code}`).sort(),
    ).toEqual(['actualEndAt:DATETIME_ORDER', 'plannedEndDate:DATE_ORDER']);
    // ガントの棒のドラッグ（日程だけを送る）
    const ok = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, {
      version: 1,
      plannedStartDate: '2026-12-06',
      plannedEndDate: '2026-12-09',
    });
    expect(ok.body).toMatchObject({ plannedStartDate: '2026-12-06', plannedEndDate: '2026-12-09' });
  });

  it('担当者は値を変えるときだけメンバーかを検査する（外れたメンバーの既存の値は保つ）', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, { plannedAssigneeId: member.user.id });
    const del = await api(t, 'DELETE', `/projects/${projectId}/members/${member.user.id}`, admin.l);
    expect(del.status).toBe(204);
    // 管理者が別の項目だけを変える：担当者はそのまま通る
    const ok = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 1, name: '変更' });
    expect(ok.status).toBe(200);
    expect(ok.body.plannedAssignee).toMatchObject({ id: member.user.id });
    // 同じ担当者を指定し直しても「変更なし」なので通る。別の（非メンバーの）担当者に変えようとすると 400
    expect(
      (
        await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, {
          version: 2,
          plannedAssigneeId: member.user.id,
        })
      ).status,
    ).toBe(200);
    const bad = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, {
      version: 2,
      actualAssigneeId: outsider.user.id,
    });
    expect(bad.body.errors[0]).toMatchObject({ field: 'actualAssigneeId', code: 'NOT_A_MEMBER' });
    // 外れた担当者本人は、もうこのプロジェクトを編集できない（404）
    expectProblem(
      await api(t, 'PATCH', `/tasks/${task.id}`, member.l, { version: 2, name: 'x' }),
      404,
      'NOT_FOUND',
    );
  });

  it('権限：閲覧者 403、メンバーでない担当者 404、アーカイブ中 409、削除済み 409（conflict.deleted）', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    expectProblem(
      await api(t, 'PATCH', `/tasks/${task.id}`, viewer.l, { version: 1, name: 'x' }),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await api(t, 'PATCH', `/tasks/${task.id}`, outsider.l, { version: 1, name: 'x' }),
      404,
      'NOT_FOUND',
    );
    expectProblem(
      await api(t, 'PATCH', `/tasks/${NO_SUCH}`, admin.l, { version: 1, name: 'x' }),
      404,
      'NOT_FOUND',
    );
    await api(t, 'DELETE', `/tasks/${task.id}?version=1`, admin.l);
    const gone = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 1, name: 'x' });
    expectProblem(gone, 409, 'VERSION_CONFLICT');
    expect(gone.body.conflict).toMatchObject({
      resource: 'task',
      id: task.id,
      deleted: true,
      current: null,
    });

    const other = await newProject();
    const t2 = await mk(other);
    const v = (await api(t, 'GET', `/projects/${other}`, admin.l)).body.version as number;
    await api(t, 'POST', `/projects/${other}/archive`, admin.l, { version: v });
    expectProblem(
      await api(t, 'PATCH', `/tasks/${t2.id}`, admin.l, { version: 1, name: 'x' }),
      409,
      'PROJECT_ARCHIVED',
    );
    expectProblem(
      await api(t, 'PATCH', `/tasks/${t2.id}`, admin.l, { version: 999 }),
      409,
      'PROJECT_ARCHIVED',
    );
  });

  it('409：他の人が先に更新した。別の項目の変更でも版が違えば反映せず、最新の内容・最終更新者を返す（REQ-054）', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    expect(
      (await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 1, name: '先の更新' }))
        .status,
    ).toBe(200);
    const r = await api(t, 'PATCH', `/tasks/${task.id}`, member.l, {
      version: 1,
      memo: '別の項目',
    });
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({
      resource: 'task',
      id: task.id,
      deleted: false,
      currentVersion: 2,
      lastUpdatedBy: { id: admin.user.id, displayName: admin.user.displayName },
      current: { id: task.id, name: '先の更新', memo: null, version: 2 },
    });
    expect(r.body.conflict.lastUpdatedAt).toMatch(/\+09:00$/);
    expect(r.body.detail).toContain(admin.user.displayName);
    // 反映されていない
    expect((await api(t, 'GET', `/tasks/${task.id}`, admin.l)).body.memo).toBeNull();
    // 同じ版を持つ同時の更新：反映は1件だけ、残りは 409（NFR-022 の小さな版）
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        api(t, 'PATCH', `/tasks/${task.id}`, n % 2 === 0 ? admin.l : member.l, {
          version: 2,
          name: `同時${n}`,
        }),
      ),
    );
    expect(results.filter((x) => x.status === 200)).toHaveLength(1);
    expect(results.filter((x) => x.status === 409)).toHaveLength(3);
    expect((await api(t, 'GET', `/tasks/${task.id}`, admin.l)).body.version).toBe(3);
  });
});

describe('#38 DELETE /tasks/{id}?version=（論理削除）', () => {
  it('管理者だけ 204。履歴に delete（名前）。一覧・かんばん・詳細から消える。もう一度は 409（deleted）', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    expectProblem(
      await api(t, 'DELETE', `/tasks/${task.id}?version=1`, member.l),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await api(t, 'DELETE', `/tasks/${task.id}?version=1`, viewer.l),
      403,
      'FORBIDDEN',
    );
    expectProblem(
      await api(t, 'DELETE', `/tasks/${task.id}?version=2`, admin.l),
      409,
      'VERSION_CONFLICT',
    );
    expectProblem(await api(t, 'DELETE', `/tasks/${task.id}`, admin.l), 400, 'VALIDATION_FAILED');
    expectProblem(
      await api(t, 'DELETE', `/tasks/${task.id}?version=x`, admin.l),
      400,
      'VALIDATION_FAILED',
    );
    expect((await api(t, 'DELETE', `/tasks/${task.id}?version=1`, admin.l)).status).toBe(204);

    const rows = await history(task.id);
    expect(rows.at(-1)).toMatchObject({
      operation: 'delete',
      oldValue: task.name,
      fieldName: null,
    });
    const row = await t.owner.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.deletedById).toBe(admin.user.id);
    expect(row.version).toBe(2);

    const list = await api(t, 'GET', `/tasks?projectId=${projectId}`, admin.l);
    expect(list.body.total).toBe(0);
    const k = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, admin.l);
    expect(k.body.columns.every((c: { cards: unknown[] }) => c.cards.length === 0)).toBe(true);
    const again = await api(t, 'DELETE', `/tasks/${task.id}?version=2`, admin.l);
    expectProblem(again, 409, 'VERSION_CONFLICT');
    expect(again.body.conflict).toMatchObject({ deleted: true, current: null });
    expectProblem(await api(t, 'DELETE', `/tasks/${NO_SUCH}?version=1`, admin.l), 404, 'NOT_FOUND');
  });

  it('アーカイブ中のプロジェクトのタスクは 409 PROJECT_ARCHIVED', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    const v = (await api(t, 'GET', `/projects/${projectId}`, admin.l)).body.version as number;
    await api(t, 'POST', `/projects/${projectId}/archive`, admin.l, { version: v });
    expectProblem(
      await api(t, 'DELETE', `/tasks/${task.id}?version=1`, admin.l),
      409,
      'PROJECT_ARCHIVED',
    );
  });
});

describe('#37 POST /tasks/{id}/move（かんばんの移動・列内の並べ替え）', () => {
  /** 状態 statuses[0] の列（自分のプロジェクトだけ）の ID の並び。 */
  async function column(projectId: string, statusId: string): Promise<string[]> {
    const k = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, admin.l);
    const col = k.body.columns.find((c: { status: { id: string } }) => c.status.id === statusId);
    return idsOf(col.cards);
  }

  it('別の状態の列へ：末尾に入る。版が上がり、前後のカードの版は変わらない', async () => {
    const projectId = await newProject();
    const [a, b] = [await mk(projectId, { statusId: statuses[1]?.id }), await mk(projectId)];
    const r = await api(t, 'POST', `/tasks/${b.id}/move`, member.l, {
      version: 1,
      statusId: statuses[1]?.id,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      id: b.id,
      status: { id: statuses[1]?.id },
      version: 2,
      lastUpdatedBy: { id: member.user.id },
    });
    expect(await column(projectId, statuses[1]?.id ?? '')).toEqual([a.id, b.id]);
    expect((await api(t, 'GET', `/tasks/${a.id}`, admin.l)).body.version).toBe(1);
    // 履歴は状態の1行だけ
    const rows = (await history(b.id)).filter((h) => h.operation === 'update');
    expect(rows.map((h) => [h.fieldName, h.oldValue, h.newValue])).toEqual([
      ['status', statuses[0]?.name, statuses[1]?.name],
    ]);
  });

  it('直前・直後のカードの間に入れる（ドラッグ）。同じ列の並べ替えは履歴に残さない', async () => {
    const projectId = await newProject();
    const [a, b, c, d] = [
      await mk(projectId),
      await mk(projectId),
      await mk(projectId),
      await mk(projectId),
    ];
    const s0 = statuses[0]?.id ?? '';
    // d を a の直後（a の下・b の上）へ
    const r1 = await api(t, 'POST', `/tasks/${d.id}/move`, member.l, {
      version: 1,
      statusId: s0,
      afterTaskId: a.id,
      beforeTaskId: b.id,
    });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body.version).toBe(2);
    expect(await column(projectId, s0)).toEqual([a.id, d.id, b.id, c.id]);
    // c を先頭（b のように beforeTaskId だけ指定：a の上）へ
    const r2 = await api(t, 'POST', `/tasks/${c.id}/move`, admin.l, {
      version: 1,
      statusId: s0,
      beforeTaskId: a.id,
    });
    expect(r2.status).toBe(200);
    expect(await column(projectId, s0)).toEqual([c.id, a.id, d.id, b.id]);
    // a を末尾（前後の指定なし）へ
    await api(t, 'POST', `/tasks/${a.id}/move`, admin.l, { version: 1, statusId: s0 });
    expect(await column(projectId, s0)).toEqual([c.id, d.id, b.id, a.id]);
    // afterTaskId だけ（d の下へ）
    await api(t, 'POST', `/tasks/${b.id}/move`, admin.l, {
      version: 1,
      statusId: s0,
      afterTaskId: c.id,
    });
    expect(await column(projectId, s0)).toEqual([c.id, b.id, d.id, a.id]);
    // 並び順だけの変更は履歴に残らない（create だけ）。前後のカードの版は動かしたとき以外変わらない
    for (const x of [a, b, c, d]) {
      expect((await history(x.id)).map((h) => h.operation)).toEqual(['create']);
    }
  });

  it('すでにその位置なら変更なし（版を進めない）', async () => {
    const projectId = await newProject();
    const a = await mk(projectId);
    const b = await mk(projectId);
    const s0 = statuses[0]?.id ?? '';
    const same = await api(t, 'POST', `/tasks/${b.id}/move`, admin.l, { version: 1, statusId: s0 });
    expect(same.status).toBe(200);
    expect(same.body.version).toBe(1); // 末尾のカードを末尾へ
    const same2 = await api(t, 'POST', `/tasks/${b.id}/move`, admin.l, {
      version: 1,
      statusId: s0,
      afterTaskId: a.id,
    });
    expect(same2.body.version).toBe(1);
  });

  it('完了扱いの状態へ動かすと進捗率 100（履歴は状態と進捗率の2行）。他の状態へ動かしても進捗率は戻らない', async () => {
    const projectId = await newProject();
    const task = await mk(projectId, { progress: 10 });
    const r = await api(t, 'POST', `/tasks/${task.id}/move`, member.l, {
      version: 1,
      statusId: doneStatus.id,
    });
    expect(r.body).toMatchObject({ progress: 100, version: 2 });
    const rows = (await history(task.id)).filter((h) => h.operation === 'update');
    expect(rows.map((h) => h.fieldName)).toEqual(['status', 'progress']);
    expect(new Set(rows.map((h) => h.batchId)).size).toBe(1);
    const back = await api(t, 'POST', `/tasks/${task.id}/move`, member.l, {
      version: 2,
      statusId: statuses[0]?.id,
    });
    expect(back.body.progress).toBe(100);
  });

  it('409 VERSION_CONFLICT（REQ-055：画面はカードを元に戻す）。最新の内容つき', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 1, name: '先' });
    const r = await api(t, 'POST', `/tasks/${task.id}/move`, member.l, {
      version: 1,
      statusId: statuses[1]?.id,
    });
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({ currentVersion: 2, current: { name: '先' } });
    expect((await api(t, 'GET', `/tasks/${task.id}`, admin.l)).body.status.id).toBe(
      statuses[0]?.id,
    );
  });

  it('409 POSITION_STALE：前後のカードが移動先の列にない・削除済み・自分自身・順序が合わない・見えない', async () => {
    const projectId = await newProject();
    const hiddenProject = await newProject({ members: false }); // 担当者はメンバーでない
    const [a, b, other, gone, hidden] = [
      await mk(projectId),
      await mk(projectId),
      await mk(projectId, { statusId: statuses[1]?.id }),
      await mk(projectId),
      await mk(hiddenProject),
    ];
    await api(t, 'DELETE', `/tasks/${gone.id}?version=1`, admin.l);
    const s0 = statuses[0]?.id ?? '';
    const move = (id: string, body: Record<string, unknown>) =>
      api(t, 'POST', `/tasks/${id}/move`, member.l, { version: 1, statusId: s0, ...body });
    const mv = await mk(projectId, { statusId: statuses[2]?.id });
    for (const body of [
      { afterTaskId: other.id }, // 別の列
      { beforeTaskId: other.id },
      { afterTaskId: gone.id }, // 削除済み
      { afterTaskId: NO_SUCH }, // 存在しない
      { afterTaskId: hidden.id }, // 見えない（NOT_FOUND と区別できない）
      { beforeTaskId: mv.id }, // 自分自身
      { afterTaskId: b.id, beforeTaskId: a.id }, // 順序が合わない
    ]) {
      expectProblem(await move(mv.id, body), 409, 'POSITION_STALE');
    }
    // 状態が無効なら 400
    const bad = await api(t, 'POST', `/tasks/${mv.id}/move`, member.l, {
      version: 1,
      statusId: NO_SUCH,
    });
    expectProblem(bad, 400, 'VALIDATION_FAILED');
    expect(bad.body.errors[0]).toMatchObject({ field: 'statusId', code: 'INVALID_REFERENCE' });
    // 失敗では何も変わらない
    expect((await api(t, 'GET', `/tasks/${mv.id}`, admin.l)).body.version).toBe(1);
  });

  it('権限：閲覧者 403、メンバーでない担当者 404、アーカイブ中 409', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    const body = { version: 1, statusId: statuses[1]?.id };
    expectProblem(await api(t, 'POST', `/tasks/${task.id}/move`, viewer.l, body), 403, 'FORBIDDEN');
    expectProblem(
      await api(t, 'POST', `/tasks/${task.id}/move`, outsider.l, body),
      404,
      'NOT_FOUND',
    );
    expectProblem(await api(t, 'POST', `/tasks/${NO_SUCH}/move`, admin.l, body), 404, 'NOT_FOUND');
    const v = (await api(t, 'GET', `/projects/${projectId}`, admin.l)).body.version as number;
    await api(t, 'POST', `/projects/${projectId}/archive`, admin.l, { version: v });
    expectProblem(
      await api(t, 'POST', `/tasks/${task.id}/move`, admin.l, body),
      409,
      'PROJECT_ARCHIVED',
    );
  });

  it('見えないプロジェクトのカードをはさんでも、全員共通の並びは保たれる（見える側の前後で挿入）', async () => {
    const projectId = await newProject();
    const hiddenProject = await newProject({ members: false });
    const a = await mk(projectId);
    await mk(hiddenProject); // a と b の間に入る見えないカード
    const b = await mk(projectId);
    const x = await mk(projectId);
    const s0 = statuses[0]?.id ?? '';
    const r = await api(t, 'POST', `/tasks/${x.id}/move`, member.l, {
      version: 1,
      statusId: s0,
      afterTaskId: a.id,
      beforeTaskId: b.id,
    });
    expect(r.status).toBe(200);
    const order = await column(projectId, s0);
    expect(order).toEqual([a.id, x.id, b.id]);
  });

  /**
   * 試験専用の状態（振り直し・位置の判定の試験用。RV3-012）。他の試験や dev のデータの列を書き換えないよう、
   * 振り直しは必ずこの状態の列の中だけで起きる。終わったら、その状態のタスクと状態を消す（落ちて残っても、
   * 次の実行の先頭で消す）。作るのは 2 つ（完了扱いの移動元は既存の状態を使う）。実行中は有効な状態が業務規則の
   * 上限（10）を一時的に超えることがあるが、`owner` で直接作るので上限の検査は受けず、試験の前提とする。
   */
  describe('試験専用の状態の列', () => {
    let sx: { id: string };
    let doneB: { id: string };
    const extraStatusIds: string[] = [];

    beforeAll(async () => {
      const max =
        (await t.owner.status.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? 0;
      const mkStatus = async (n: number, isDone: boolean) => {
        const s = await t.owner.status.create({
          data: { name: uniqueName('試験状態').slice(0, 30), sortOrder: max + n, isDone },
          select: { id: true },
        });
        extraStatusIds.push(s.id);
        return s;
      };
      sx = await mkStatus(1000, false);
      doneB = await mkStatus(1001, true); // ④の移動先（移動元は既存の完了扱いの状態 doneStatus）
    });

    afterAll(async () => {
      await t.owner.task.deleteMany({ where: { statusId: { in: extraStatusIds } } });
      await t.owner.status.deleteMany({ where: { id: { in: extraStatusIds } } });
    });

    it('キーが同じカードが並んでも順序が決まり、振り直しても他のカードの版・更新者・更新日時は変わらない（DES-065）', async () => {
      const projectId = await newProject();
      const cards = [
        await mk(projectId, { statusId: sx.id }),
        await mk(projectId, { statusId: sx.id }),
        await mk(projectId, { statusId: sx.id }),
        await mk(projectId, { statusId: sx.id }),
      ];
      const s0 = sx.id;
      // 同じキーを強制する（2人が同じ前後の間に同時に入れた状態）。順序は (sort_key, id)。
      await t.owner.task.updateMany({
        where: { id: { in: cards.map((c) => c.id) } },
        data: { sortKey: 'a5' },
      });
      const tieOrder = [...cards.map((c) => c.id)].sort();
      expect(await column(projectId, s0)).toEqual(tieOrder);
      const beforeRows = await t.owner.task.findMany({
        where: { id: { in: cards.map((c) => c.id) } },
      });
      const beforeChange = new Map(beforeRows.map((r) => [r.id, r.changeNo]));
      // 末尾のカードを先頭のカードの直後へ：前後が同じキーなので間に入れられず、列全体を振り直す
      const [first, second, , last] = tieOrder as [string, string, string, string];
      const r = await api(t, 'POST', `/tasks/${last}/move`, admin.l, {
        version: 1,
        statusId: s0,
        afterTaskId: first,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const middle = tieOrder[2] as string;
      expect(await column(projectId, s0)).toEqual([first, last, second, middle]);
      const afterRows = await t.owner.task.findMany({
        where: { id: { in: cards.map((c) => c.id) } },
      });
      for (const row of afterRows) {
        const old = beforeRows.find((b) => b.id === row.id);
        if (row.id === last) {
          expect(row.version).toBe(2);
          continue;
        }
        // 振り直し：版番号・最終更新者・日時は変えず、変更番号だけが進む
        expect(row.version).toBe(1);
        expect(row.updatedById).toBe(old?.updatedById);
        expect(row.updatedAt.getTime()).toBe(old?.updatedAt.getTime());
        expect(row.changeNo > (beforeChange.get(row.id) ?? 0n)).toBe(true);
      }
      // キーは重複しなくなる
      expect(new Set(afterRows.map((x) => x.sortKey)).size).toBe(4);
    });

    it('キーが長くなりすぎる（64文字超）ときも振り直して、並びは保たれる', async () => {
      const projectId = await newProject();
      const [a, b, x] = [
        await mk(projectId, { statusId: sx.id }),
        await mk(projectId, { statusId: sx.id }),
        await mk(projectId, { statusId: sx.id }),
      ];
      const s0 = sx.id;
      // a と b を、64文字のキーで隣り合わせにする（間に作ると 64 文字を超える）
      const long = 'a' + '0'.repeat(30) + '1';
      await t.owner.task.update({
        where: { id: a.id },
        data: { sortKey: `${long}${'V'.repeat(32)}` },
      });
      await t.owner.task.update({
        where: { id: b.id },
        data: { sortKey: `${long}${'V'.repeat(31)}W` },
      });
      const order = await column(projectId, s0);
      const [first, second] = order.filter((id) => id === a.id || id === b.id);
      const r = await api(t, 'POST', `/tasks/${x.id}/move`, admin.l, {
        version: 1,
        statusId: s0,
        afterTaskId: first,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const after = await column(projectId, s0);
      expect(after.indexOf(first as string)).toBeLessThan(after.indexOf(x.id));
      expect(after.indexOf(x.id)).toBeLessThan(after.indexOf(second as string));
      const keys = await t.owner.task.findMany({ where: { projectId } });
      expect(keys.every((k) => k.sortKey.length <= 64 && /^[0-9A-Za-z]+$/.test(k.sortKey))).toBe(
        true,
      );
    });

    it('SEC-081：両方指定。見えないカードが A と X の間にあっても、見える並びが同じなら版を進めない', async () => {
      const projectId = await newProject();
      const hiddenProject = await newProject({ members: false });
      const a = await mk(projectId, { statusId: sx.id });
      const hidden = await mk(hiddenProject, { statusId: sx.id }); // 全体の並びで A と X の間
      const x = await mk(projectId, { statusId: sx.id });
      const b = await mk(projectId, { statusId: sx.id });
      const move = (who: Actor, body: Record<string, unknown>) =>
        api(t, 'POST', `/tasks/${x.id}/move`, who.l, { version: 1, statusId: sx.id, ...body });
      // 見える並びは A・X・B。{after: A, before: B} はすでにその位置：版は変わらない（隠れたカードの有無が漏れない）
      const same = await move(member, { afterTaskId: a.id, beforeTaskId: b.id });
      expect(same.status).toBe(200);
      expect(same.body.version).toBe(1);
      expect((await move(member, { afterTaskId: a.id })).body.version).toBe(1);
      expect((await move(member, { beforeTaskId: b.id })).body.version).toBe(1);
      // 両方指定は「A < X < B」で決まるので、管理者でも同じ結果（隠れたカードの有無に依らない）
      expect((await move(admin, { afterTaskId: a.id, beforeTaskId: b.id })).body.version).toBe(1);
      expect(hidden.id).toBeTruthy();
      // 見える並びが実際に変わる指定は、これまでどおり動く（A を X の下へ）
      const reorder = await api(t, 'POST', `/tasks/${a.id}/move`, member.l, {
        version: 1,
        statusId: sx.id,
        afterTaskId: x.id,
      });
      expect(reorder.body.version).toBe(2);
      expect(await column(projectId, sx.id)).toEqual([x.id, a.id, b.id]);
    });

    it('SEC-081：前後の指定なし（末尾へ）。見えないカードが X の後ろにあっても、X が見える最後なら版を進めない', async () => {
      const projectId = await newProject();
      const hiddenProject = await newProject({ members: false });
      const a = await mk(projectId, { statusId: sx.id });
      const x = await mk(projectId, { statusId: sx.id });
      await mk(hiddenProject, { statusId: sx.id }); // X の後ろ（全体の末尾）
      const move = (who: Actor, id: string, version: number) =>
        api(t, 'POST', `/tasks/${id}/move`, who.l, { version, statusId: sx.id });
      expect((await move(member, x.id, 1)).body.version).toBe(1);
      // 管理者には隠れたカードが末尾に見えるので、動く
      expect((await move(admin, x.id, 1)).body.version).toBe(2);
      // A は見える並びの末尾ではない：担当者でも動く
      expect((await move(member, a.id, 1)).body.version).toBe(2);
    });

    it('RV3-011 ①：削除済みのタスクの移動は 409（conflict.deleted: true）', async () => {
      const projectId = await newProject();
      const task = await mk(projectId, { statusId: sx.id });
      expect((await api(t, 'DELETE', `/tasks/${task.id}?version=1`, admin.l)).status).toBe(204);
      const r = await api(t, 'POST', `/tasks/${task.id}/move`, admin.l, {
        version: 1,
        statusId: sx.id,
      });
      expectProblem(r, 409, 'VERSION_CONFLICT');
      expect(r.body.conflict).toMatchObject({ resource: 'task', id: task.id, deleted: true });
    });

    it('RV3-011 ②：別の列へ、前後のカードを指定して移動できる（ドラッグで列をまたぐ）', async () => {
      const projectId = await newProject();
      const p = await mk(projectId, { statusId: sx.id });
      const q = await mk(projectId, { statusId: sx.id });
      const m = await mk(projectId); // 先頭の状態
      const r = await api(t, 'POST', `/tasks/${m.id}/move`, member.l, {
        version: 1,
        statusId: sx.id,
        afterTaskId: p.id,
        beforeTaskId: q.id,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ status: { id: sx.id }, version: 2 });
      expect(await column(projectId, sx.id)).toEqual([p.id, m.id, q.id]);
    });

    it('RV3-011 ③：beforeTaskId だけを指定したときの振り直し（直前と直後が同じキー）', async () => {
      const projectId = await newProject();
      const cards = [
        await mk(projectId, { statusId: sx.id }),
        await mk(projectId, { statusId: sx.id }),
        await mk(projectId, { statusId: sx.id }),
        await mk(projectId, { statusId: sx.id }),
      ];
      await t.owner.task.updateMany({
        where: { id: { in: cards.map((c) => c.id) } },
        data: { sortKey: 'a5' },
      });
      const [first, second, third, last] = cards.map((c) => c.id).sort() as [
        string,
        string,
        string,
        string,
      ];
      expect(await column(projectId, sx.id)).toEqual([first, second, third, last]);
      const r = await api(t, 'POST', `/tasks/${last}/move`, admin.l, {
        version: 1,
        statusId: sx.id,
        beforeTaskId: second,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.version).toBe(2);
      expect(await column(projectId, sx.id)).toEqual([first, last, second, third]);
    });

    it('RV3-011 ④：完了扱いの状態から別の完了扱いの状態へ動かすと、進捗率は 100 になる（データ編 2.12 (6)）', async () => {
      const projectId = await newProject();
      const task = await mk(projectId, { statusId: doneStatus.id, progress: 40 }); // 登録では自動で 100 にならない（J-5）
      expect(task.progress).toBe(40);
      const r = await api(t, 'POST', `/tasks/${task.id}/move`, member.l, {
        version: 1,
        statusId: doneB.id,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ status: { id: doneB.id }, progress: 100, version: 2 });
      const rows = (await history(task.id)).filter((h) => h.operation === 'update');
      expect(rows.map((h) => h.fieldName)).toEqual(['status', 'progress']);
    });
  });
});

describe('#33 GET /tasks（一覧）', () => {
  it('応答の形：items・total・limit・offset・cursor・today・dueSoonDays。memo を含まず、no は並べ替え後の連番', async () => {
    const projectId = await newProject();
    const a = await mk(projectId, { memo: '含まれない' });
    const b = await mk(projectId);
    const r = await api(t, 'GET', `/tasks?projectId=${projectId}`, admin.l);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ total: 2, limit: 100, offset: 0 });
    expect(typeof r.body.cursor).toBe('number');
    expect(r.body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.body.dueSoonDays).toBe(3);
    expect(r.body.items.map((i: { id: string; no: number }) => [i.id, i.no])).toEqual([
      [a.id, 1],
      [b.id, 2],
    ]);
    expect('memo' in r.body.items[0]).toBe(false);
    expect(r.body.items[0].project).toMatchObject({ id: projectId, isArchived: false });
    // offset を付けると no は続きの番号
    const page = await api(t, 'GET', `/tasks?projectId=${projectId}&limit=1&offset=1`, admin.l);
    expect(page.body).toMatchObject({ total: 2, limit: 1, offset: 1 });
    expect(page.body.items.map((i: { id: string; no: number }) => [i.id, i.no])).toEqual([
      [b.id, 2],
    ]);
  });

  it('limit の境界：1000 は通り、1001・0・文字列は 400。未知のクエリも 400', async () => {
    const projectId = await newProject();
    expect((await api(t, 'GET', `/tasks?projectId=${projectId}&limit=1000`, admin.l)).status).toBe(
      200,
    );
    for (const q of [
      'limit=1001',
      'limit=0',
      'limit=x',
      'offset=-1',
      'bogus=1',
      'sort=bogus:asc',
      'due=later',
      'mine=yes',
    ]) {
      expectProblem(
        await api(t, 'GET', `/tasks?projectId=${projectId}&${q}`, admin.l),
        400,
        'VALIDATION_FAILED',
      );
    }
  });

  it('権限の範囲：担当者・閲覧者はメンバーのプロジェクトだけ。メンバーでない projectId の指定は 404', async () => {
    const mine = await newProject();
    const hidden = await newProject({ members: false });
    const t1 = await mk(mine);
    const t2 = await mk(hidden);
    const r = await api(t, 'GET', '/tasks?limit=1000', member.l);
    const ids = idsOf(r.body.items);
    expect(ids).toContain(t1.id);
    expect(ids).not.toContain(t2.id);
    expect(idsOf((await api(t, 'GET', '/tasks?limit=1000', viewer.l)).body.items)).not.toContain(
      t2.id,
    );
    // 管理者は全プロジェクト
    expect(idsOf((await api(t, 'GET', '/tasks?limit=1000', admin.l)).body.items)).toEqual(
      expect.arrayContaining([t1.id, t2.id]),
    );
    expectProblem(await api(t, 'GET', `/tasks?projectId=${hidden}`, member.l), 404, 'NOT_FOUND');
    expectProblem(
      await api(t, 'GET', `/tasks?projectId=${mine}&projectId=${hidden}`, member.l),
      404,
      'NOT_FOUND',
    );
    expectProblem(await api(t, 'GET', `/tasks?projectId=${NO_SUCH}`, admin.l), 404, 'NOT_FOUND');
    // 複数のプロジェクト（OR）
    const both = await api(t, 'GET', `/tasks?projectId=${mine}&projectId=${hidden}`, admin.l);
    expect(idsOf(both.body.items).sort()).toEqual([t1.id, t2.id].sort());
  });

  it('アーカイブ中：projectId がなければ除き（includeArchived=true で含む）、projectId を指定すれば返す', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    const v = (await api(t, 'GET', `/projects/${projectId}`, admin.l)).body.version as number;
    await api(t, 'POST', `/projects/${projectId}/archive`, admin.l, { version: v });
    const all = await api(t, 'GET', '/tasks?limit=1000', admin.l);
    expect(idsOf(all.body.items)).not.toContain(task.id);
    const inc = await api(t, 'GET', '/tasks?limit=1000&includeArchived=true', admin.l);
    expect(idsOf(inc.body.items)).toContain(task.id);
    const byProject = await api(t, 'GET', `/tasks?projectId=${projectId}`, member.l);
    expect(idsOf(byProject.body.items)).toEqual([task.id]); // 読み取りはできる
    // RV3-018：応答にアーカイブ中かが載る（一覧・詳細・かんばんのカード）
    expect(byProject.body.items[0].project.isArchived).toBe(true);
    expect((await api(t, 'GET', `/tasks/${task.id}`, member.l)).body.project.isArchived).toBe(true);
    const kan = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, member.l);
    const cards = kan.body.columns.flatMap((c: { cards: { project: object }[] }) => c.cards);
    expect(cards[0].project).toMatchObject({ id: projectId, isArchived: true });
  });

  it('絞り込み：状態・担当者・mine・期間・期限（切れ／間近）。すべて AND', async () => {
    const projectId = await newProject();
    const today = (await api(t, 'GET', `/tasks?projectId=${projectId}`, admin.l)).body
      .today as string;
    const plus = (n: number) => {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const overdue = await mk(projectId, {
      plannedEndDate: plus(-1),
      plannedAssigneeId: member.user.id,
    });
    const dueToday = await mk(projectId, {
      plannedEndDate: plus(0),
      actualAssigneeId: member.user.id,
    });
    const soon = await mk(projectId, { plannedEndDate: plus(3) });
    const far = await mk(projectId, { plannedEndDate: plus(4), statusId: statuses[1]?.id });
    const done = await mk(projectId, { plannedEndDate: plus(-5), statusId: doneStatus.id });
    const none = await mk(projectId);
    const q = async (qs: string, who: Actor = admin) =>
      idsOf((await api(t, 'GET', `/tasks?projectId=${projectId}&${qs}`, who.l)).body.items).sort();
    const sorted = (...xs: { id: string }[]) => xs.map((x) => x.id).sort();

    expect(await q('due=overdue')).toEqual(sorted(overdue)); // 完了扱いは期限切れにならない
    expect(await q('due=soon')).toEqual(sorted(dueToday, soon)); // 当日〜N日後
    expect(await q('due=overdue&plannedEndTo=' + plus(-2))).toEqual([]); // 期間と併用すれば AND
    expect(await q(`plannedEndFrom=${plus(0)}`)).toEqual(sorted(dueToday, soon, far));
    expect(await q(`plannedEndFrom=${plus(0)}&plannedEndTo=${plus(3)}`)).toEqual(
      sorted(dueToday, soon),
    );
    expect(await q(`statusId=${statuses[1]?.id}`)).toEqual(sorted(far));
    expect(await q(`statusId=${statuses[1]?.id}&statusId=${doneStatus.id}`)).toEqual(
      sorted(far, done),
    );
    expect(await q(`plannedAssigneeId=${member.user.id}`)).toEqual(sorted(overdue));
    expect(await q(`actualAssigneeId=${member.user.id}`)).toEqual(sorted(dueToday));
    // RV3-006：担当者は繰り返せて（OR）、none は未設定
    expect(
      await q(`plannedAssigneeId=${member.user.id}&plannedAssigneeId=${viewer.user.id}`),
    ).toEqual(sorted(overdue));
    expect(await q('plannedAssigneeId=none')).toEqual(sorted(dueToday, soon, far, done, none));
    expect(await q(`plannedAssigneeId=none&plannedAssigneeId=${member.user.id}`)).toEqual(
      sorted(overdue, dueToday, soon, far, done, none),
    );
    expect(await q('actualAssigneeId=none')).toEqual(sorted(overdue, soon, far, done, none));
    expect(await q(`actualAssigneeId=${member.user.id}&plannedAssigneeId=none`)).toEqual(
      sorted(dueToday),
    ); // 予定と実は AND
    expectProblem(
      await api(t, 'GET', `/tasks?projectId=${projectId}&plannedAssigneeId=NONE`, admin.l),
      400,
      'VALIDATION_FAILED',
    );
    expect(await q('mine=true', member)).toEqual(sorted(overdue, dueToday)); // 予定担当者または実担当者が自分
    expect(await q('mine=true&due=soon', member)).toEqual(sorted(dueToday));
    expect(await q('mine=false', member)).toHaveLength(6);
    expect(none.id).toBeTruthy();
  });

  it('並べ替え：各項目の昇順・降順。空は常に末尾。同順位は登録順で安定', async () => {
    const projectId = await newProject();
    const a = await mk(projectId, {
      name: 'ウ',
      plannedStartDate: '2026-12-03',
      plannedHours: '3',
      actualHours: '1',
      progress: 30,
    });
    const b = await mk(projectId, {
      name: 'ア',
      plannedStartDate: '2026-12-01',
      plannedHours: '1',
      actualHours: '5',
      progress: 10,
      statusId: statuses[2]?.id,
    });
    const c = await mk(projectId, { name: 'イ' }); // 日付・工数が空
    const d = await mk(projectId, {
      name: 'エ',
      plannedStartDate: '2026-12-01',
      plannedHours: '2',
      actualHours: '2',
      progress: 10,
    });
    const order = async (sort: string) =>
      idsOf(
        (await api(t, 'GET', `/tasks?projectId=${projectId}&sort=${sort}`, admin.l)).body.items,
      );
    // 既定・no は登録順
    expect(await order('no:asc')).toEqual([a.id, b.id, c.id, d.id]);
    expect(await order('no:desc')).toEqual([d.id, c.id, b.id, a.id]);
    // 名前：日本語の照合順序（ア < イ < ウ < エ）
    expect(await order('name:asc')).toEqual([b.id, c.id, a.id, d.id]);
    expect(await order('name:desc')).toEqual([d.id, a.id, c.id, b.id]);
    // 日付：空は昇順・降順とも末尾。同じ日付は登録順
    expect(await order('plannedStartDate:asc')).toEqual([b.id, d.id, a.id, c.id]);
    expect(await order('plannedStartDate:desc')).toEqual([a.id, b.id, d.id, c.id]);
    // 予定工数
    expect(await order('plannedHours:asc')).toEqual([b.id, d.id, a.id, c.id]);
    // 予実差異（実 − 予定。どちらかが空なら空）：a=-2、b=+4、d=0
    expect(await order('hoursVariance:asc')).toEqual([a.id, d.id, b.id, c.id]);
    expect(await order('hoursVariance:desc')).toEqual([b.id, d.id, a.id, c.id]);
    // 進捗率・状態（状態の並び順）
    expect(await order('progress:desc')).toEqual([a.id, b.id, d.id, c.id].filter(Boolean));
    expect(await order('status:desc')).toEqual([b.id, a.id, c.id, d.id]);
    expect(await order('updatedAt:asc')).toEqual([a.id, b.id, c.id, d.id]);
  });

  it('並べ替え（その他の項目）：担当者名・プロジェクト名・区分・工程・実績日時・実工数が、エラーなく並ぶ', async () => {
    const projectId = await newProject();
    const proc = await api(t, 'POST', `/projects/${projectId}/processes`, admin.l, {
      name: '工程',
    });
    const a = await mk(projectId, {
      processId: proc.body.id,
      plannedAssigneeId: member.user.id,
      actualAssigneeId: viewer.user.id,
      actualStartAt: '2026-12-01T09:00:00+09:00',
      actualEndAt: '2026-12-01T10:00:00+09:00',
      actualHours: '1',
    });
    const b = await mk(projectId);
    for (const f of [
      'projectCategory',
      'projectName',
      'process',
      'plannedAssignee',
      'actualAssignee',
      'actualStartAt',
      'actualEndAt',
      'actualHours',
      'plannedEndDate',
    ]) {
      for (const dir of ['asc', 'desc']) {
        const r = await api(t, 'GET', `/tasks?projectId=${projectId}&sort=${f}:${dir}`, admin.l);
        expect(r.status, `${f}:${dir} ${JSON.stringify(r.body)}`).toBe(200);
        // 空（b）は常に末尾（値のある a が先）。値がともに空の項目は登録順
        const ids = idsOf(r.body.items);
        if (
          [
            'process',
            'plannedAssignee',
            'actualAssignee',
            'actualStartAt',
            'actualEndAt',
            'actualHours',
          ].includes(f)
        ) {
          expect(ids, `${f}:${dir}`).toEqual([a.id, b.id]);
        }
      }
    }
  });

  it('一覧の項目：期限の印は返さず、予実差異・工程・担当者・最終更新者を含む', async () => {
    const projectId = await newProject();
    const proc = await api(t, 'POST', `/projects/${projectId}/processes`, admin.l, {
      name: '工程A',
    });
    await mk(projectId, {
      processId: proc.body.id,
      plannedHours: '2',
      actualHours: '3.25',
      plannedAssigneeId: member.user.id,
    });
    const item = (await api(t, 'GET', `/tasks?projectId=${projectId}`, viewer.l)).body.items[0];
    expect(item).toMatchObject({
      process: { name: '工程A' },
      hoursVariance: '1.25',
      plannedAssignee: { id: member.user.id },
      lastUpdatedBy: { id: admin.user.id },
      progress: 0,
    });
    expect('overdue' in item).toBe(false);
  });
});

describe('#41 GET /views/kanban（かんばん）', () => {
  it('状態の設定順に全列（0件の列を含む）。cards は列内の並び。count は絞り込み後の件数。カードの項目', async () => {
    const projectId = await newProject();
    const proc = await api(t, 'POST', `/projects/${projectId}/processes`, admin.l, {
      name: '工程',
    });
    const a = await mk(projectId, {
      plannedEndDate: '2026-12-01',
      plannedHours: '1',
      actualHours: '3',
      plannedAssigneeId: member.user.id,
      progress: 40,
      processId: proc.body.id,
    });
    const b = await mk(projectId, { statusId: doneStatus.id });
    const r = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, member.l);
    expect(r.status).toBe(200);
    expect(r.body.columns.map((c: { status: { id: string } }) => c.status.id)).toEqual(
      statuses.map((s) => s.id),
    );
    expect(r.body.columns[0].status).toMatchObject({
      id: statuses[0]?.id,
      name: statuses[0]?.name,
      isDone: false,
      sortOrder: expect.any(Number),
    });
    expect(r.body.columns.map((c: { count: number }) => c.count)).toEqual(
      statuses.map((s) => (s.id === statuses[0]?.id ? 1 : s.id === doneStatus.id ? 1 : 0)),
    );
    expect(r.body).toMatchObject({ dueSoonDays: 3 });
    expect(typeof r.body.cursor).toBe('number');
    const card = r.body.columns[0].cards[0];
    expect(card).toEqual({
      id: a.id,
      version: 1,
      project: { id: projectId, name: expect.any(String), isArchived: false },
      category: expect.objectContaining({ name: expect.any(String) }),
      name: a.name,
      plannedEndDate: '2026-12-01',
      plannedAssignee: { id: member.user.id, displayName: member.user.displayName },
      actualAssignee: null,
      plannedHours: '1.00',
      actualHours: '3.00',
      hoursVariance: '2.00',
      progress: 40,
    });
    const doneCol = r.body.columns.find(
      (c: { status: { id: string } }) => c.status.id === doneStatus.id,
    );
    expect(idsOf(doneCol.cards)).toEqual([b.id]);
  });

  it('絞り込み（mine・担当者・期限）。statusId・sort・limit・offset は受け付けない（400）', async () => {
    const projectId = await newProject();
    const a = await mk(projectId, {
      plannedAssigneeId: member.user.id,
      plannedEndDate: '2000-01-01',
    });
    await mk(projectId);
    const mine = await api(t, 'GET', `/views/kanban?projectId=${projectId}&mine=true`, member.l);
    expect(mine.body.columns[0].count).toBe(1);
    expect(mine.body.columns[0].cards[0].id).toBe(a.id);
    // RV3-006：担当者の複数指定・none は一覧と同じ（かんばんでも使える）
    const kanbanIds = async (qs: string) =>
      (await api(t, 'GET', `/views/kanban?projectId=${projectId}&${qs}`, admin.l)).body.columns
        .flatMap((c: { cards: { id: string }[] }) => c.cards.map((x) => x.id))
        .sort();
    expect(
      await kanbanIds(`plannedAssigneeId=${member.user.id}&plannedAssigneeId=${viewer.user.id}`),
    ).toEqual([a.id]);
    expect(await kanbanIds('plannedAssigneeId=none')).toHaveLength(1);
    expect(
      await kanbanIds(`plannedAssigneeId=none&plannedAssigneeId=${member.user.id}`),
    ).toHaveLength(2);
    const od = await api(t, 'GET', `/views/kanban?projectId=${projectId}&due=overdue`, admin.l);
    expect(od.body.columns[0].count).toBe(1);
    for (const q of ['statusId=' + statuses[0]?.id, 'sort=name:asc', 'limit=10', 'offset=1']) {
      expectProblem(
        await api(t, 'GET', `/views/kanban?projectId=${projectId}&${q}`, admin.l),
        400,
        'VALIDATION_FAILED',
      );
    }
  });

  it('権限の範囲：メンバーのプロジェクトだけ。メンバーでない projectId は 404', async () => {
    const mine = await newProject();
    const hidden = await newProject({ members: false });
    const t1 = await mk(mine);
    const t2 = await mk(hidden);
    const r = await api(t, 'GET', '/views/kanban', viewer.l);
    const all = r.body.columns.flatMap((c: { cards: { id: string }[] }) =>
      c.cards.map((x) => x.id),
    );
    expect(all).toContain(t1.id);
    expect(all).not.toContain(t2.id);
    expectProblem(
      await api(t, 'GET', `/views/kanban?projectId=${hidden}`, viewer.l),
      404,
      'NOT_FOUND',
    );
  });

  it('一覧とかんばんは同じ絞り込みの定義：同じ条件で、同じタスクの集合を返す（REQ-047 の共用の確認）', async () => {
    const projectId = await newProject();
    const today = (await api(t, 'GET', `/tasks?projectId=${projectId}`, admin.l)).body
      .today as string;
    await mk(projectId, { plannedEndDate: '2000-01-01', plannedAssigneeId: member.user.id });
    await mk(projectId, { plannedEndDate: today });
    await mk(projectId);
    for (const qs of ['due=overdue', 'due=soon', 'mine=true', `plannedEndFrom=${today}`, '']) {
      const list = await api(t, 'GET', `/tasks?projectId=${projectId}&${qs}`, member.l);
      const kan = await api(t, 'GET', `/views/kanban?projectId=${projectId}&${qs}`, member.l);
      const fromKanban = kan.body.columns.flatMap((c: { cards: { id: string }[] }) =>
        c.cards.map((x) => x.id),
      );
      expect(fromKanban.sort(), qs).toEqual(idsOf(list.body.items).sort());
    }
  });
});

describe('変更履歴（データ編 2.10）：書き込みごとの batch_id', () => {
  it('登録→編集→移動→削除：種類・項目・操作者が記録され、別々の操作は別の batch_id', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    await api(t, 'PATCH', `/tasks/${task.id}`, member.l, { version: 1, name: '改名' });
    await api(t, 'POST', `/tasks/${task.id}/move`, admin.l, {
      version: 2,
      statusId: statuses[1]?.id,
    });
    await api(t, 'DELETE', `/tasks/${task.id}?version=3`, admin.l);
    const rows = await history(task.id);
    expect(rows.map((h) => [h.operation, h.fieldName])).toEqual([
      ['create', null],
      ['update', 'name'],
      ['update', 'status'],
      ['delete', null],
    ]);
    expect(new Set(rows.map((h) => h.batchId)).size).toBe(4);
    expect(rows.map((h) => h.actorId)).toEqual([
      admin.user.id,
      member.user.id,
      admin.user.id,
      admin.user.id,
    ]);
    expect(rows.every((h) => h.projectId === projectId && h.entityType === 'task')).toBe(true);
  });

  it('失敗した書き込み（検査・409・権限）は、履歴を残さない', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 1, name: 'x'.repeat(101) });
    await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, { version: 7, name: 'y' });
    await api(t, 'PATCH', `/tasks/${task.id}`, viewer.l, { version: 1, name: 'y' });
    await api(t, 'POST', `/tasks/${task.id}/move`, admin.l, { version: 1, statusId: NO_SUCH });
    expect(await history(task.id)).toHaveLength(1);
  });
});

describe('実行者の読み直し（書き込みの中。RV1-007 と同じ考え方）', () => {
  it('降格・無効化された担当者の書き込みは、ガードを通った後でも 403', async () => {
    const projectId = await newProject();
    const task = await mk(projectId);
    const demoted = await newUser(t, 'member');
    await api(t, 'POST', `/projects/${projectId}/members`, admin.l, { userId: demoted.user.id });
    // 権限は DB で直接変える（ガードが次の要求から 403 にするため、セッションの権限は読み直される）
    await t.owner.user.update({ where: { id: demoted.user.id }, data: { role: 'viewer' } });
    expectProblem(
      await api(t, 'PATCH', `/tasks/${task.id}`, demoted.l, { version: 1, name: 'x' }),
      403,
      'FORBIDDEN',
    );
  });
});
