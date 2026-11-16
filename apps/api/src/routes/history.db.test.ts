/**
 * 変更履歴の参照 API（#39 GET /tasks/{id}/history、#40 GET /projects/{id}/history。DES-060）の結合試験。
 * 試験用 DB に対して実際のアプリを呼ぶ。実行：pnpm --filter @app/api test:db
 * 確かめること：新しい順・値の表記（状態名・担当者の表示名）、ページ、範囲（メンバーでない・削除済み・管理者以外）、
 * #40 の絞り込み（entityType・taskId・operation・from・to）、削除済みタスクの履歴を範囲の外へ出さないこと。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysToDateOnly, todayInJst } from '@app/shared';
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
let viewer: Actor;
let outsider: Actor;
let todo: { id: string; name: string; isDone: boolean };
let done: { id: string; name: string; isDone: boolean };
let project: string;
let otherProject: string;
const projectIds: string[] = [];
const NO_SUCH = '00000000-0000-4000-8000-000000000000';
const today = todayInJst(new Date());

async function newProject(members: Actor[]): Promise<string> {
  const categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
  const r = await api(t, 'POST', '/projects', admin.l, {
    name: uniqueName('履歴試験'),
    categoryId,
  });
  expect(r.status).toBe(201);
  const id = r.body.id as string;
  projectIds.push(id);
  for (const m of members) {
    const added = await api(t, 'POST', `/projects/${id}/members`, admin.l, { userId: m.user.id });
    expect([200, 201]).toContain(added.status);
  }
  return id;
}

async function mk(projectId: string, who: Actor, extra: Record<string, unknown> = {}) {
  const r = await api(t, 'POST', '/tasks', who.l, { projectId, name: uniqueName('T'), ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; version: number; name: string };
}

type Entry = {
  id: number;
  batchId: string;
  occurredAt: string;
  actor: { id: string; displayName: string };
  operation: string;
  entity: { type: string; id: string; name: string };
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  importId: string | null;
};

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  viewer = await newUser(t, 'viewer');
  outsider = await newUser(t, 'member');
  const statuses = await t.owner.status.findMany({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, isDone: true },
  });
  todo = statuses[0]!;
  done = statuses.find((s) => s.isDone)!;
  expect(todo.isDone).toBe(false);
  expect(done).toBeDefined();
  project = await newProject([member, viewer]);
  otherProject = await newProject([outsider]);
});

afterAll(async () => {
  await t.owner.task.deleteMany({ where: { projectId: { in: projectIds } } });
  // 作ったプロジェクトは、試験の後にアーカイブして一覧・ダッシュボードから外す（物理削除は履歴・メンバーの外部キーで不可。RV4-019）。
  await t.owner.project.updateMany({
    where: { id: { in: projectIds }, isArchived: false },
    data: { isArchived: true, archivedAt: new Date() },
  });
  await t.close();
});

describe('#39 GET /tasks/{id}/history', () => {
  it('新しい順。登録は1件、変更は項目ごとに1行（同じ batchId）。状態は名前、担当者は表示名で返す', async () => {
    const task = await mk(project, member);
    const upd = await api(t, 'PATCH', `/tasks/${task.id}`, member.l, {
      version: task.version,
      name: '改名後',
      statusId: done.id, // 完了扱い → 進捗率 100 も同じ操作で変わる
      plannedAssigneeId: member.user.id,
      plannedStartDate: '2026-12-01',
    });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);

    const r = await api(t, 'GET', `/tasks/${task.id}/history`, viewer.l); // 閲覧者（メンバー）も読める
    expect(r.status).toBe(200);
    const items = r.body.items as Entry[];
    expect(r.body).toMatchObject({ total: items.length, limit: 50, offset: 0 });
    // 新しい順（id 降順）
    expect(items.map((i) => i.id)).toEqual([...items.map((i) => i.id)].sort((a, b) => b - a));
    const created = items[items.length - 1]!;
    expect(created).toMatchObject({
      operation: 'create',
      field: null,
      oldValue: null,
      newValue: task.name,
      importId: null,
      actor: { id: member.user.id, displayName: member.user.displayName },
      entity: { type: 'task', id: task.id, name: '改名後' }, // 名前は現在の名前
    });
    expect(created.occurredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/);
    const updates = items.filter((i) => i.operation === 'update');
    const byField = new Map(updates.map((u) => [u.field, u]));
    expect([...byField.keys()].sort()).toEqual(
      ['name', 'plannedAssignee', 'plannedStartDate', 'progress', 'status'].sort(),
    );
    expect(byField.get('status')).toMatchObject({ oldValue: todo.name, newValue: done.name });
    expect(byField.get('name')).toMatchObject({ oldValue: task.name, newValue: '改名後' });
    expect(byField.get('plannedStartDate')).toMatchObject({
      oldValue: null,
      newValue: '2026-12-01',
    });
    expect(byField.get('progress')).toMatchObject({ oldValue: '0', newValue: '100' });
    // 担当者は ID ではなく表示名（匿名化・改名を反映するため。DES 2.10）
    expect(byField.get('plannedAssignee')).toMatchObject({
      oldValue: null,
      newValue: member.user.displayName,
    });
    expect(new Set(updates.map((u) => u.batchId)).size).toBe(1);
    expect(updates[0]!.batchId).not.toBe(created.batchId);
  });

  it('担当者の表示名は、いまの表示名（改名しても履歴に反映される）', async () => {
    const assignee = await newUser(t, 'member');
    await api(t, 'POST', `/projects/${project}/members`, admin.l, { userId: assignee.user.id });
    const task = await mk(project, admin, { plannedAssigneeId: assignee.user.id });
    const upd = await api(t, 'PATCH', `/tasks/${task.id}`, admin.l, {
      version: 1,
      plannedAssigneeId: null,
    });
    expect(upd.status).toBe(200);
    const renamed = uniqueName('改名者');
    await t.owner.user.update({ where: { id: assignee.user.id }, data: { displayName: renamed } });
    const r = await api(t, 'GET', `/tasks/${task.id}/history`, member.l);
    const row = (r.body.items as Entry[]).find((i) => i.field === 'plannedAssignee');
    expect(row).toMatchObject({ oldValue: renamed, newValue: null });
  });

  it('limit・offset・total。limit は最大 200（201 は 400）、offset は 0 以上', async () => {
    const task = await mk(project, member);
    let version = task.version;
    for (const name of ['a', 'b', 'c']) {
      const u = await api(t, 'PATCH', `/tasks/${task.id}`, member.l, { version, name });
      expect(u.status).toBe(200);
      version = u.body.version as number;
    }
    const all = await api(t, 'GET', `/tasks/${task.id}/history`, member.l);
    expect(all.body.total).toBe(4);
    const page1 = await api(t, 'GET', `/tasks/${task.id}/history?limit=2`, member.l);
    const page2 = await api(t, 'GET', `/tasks/${task.id}/history?limit=2&offset=2`, member.l);
    expect(page1.body).toMatchObject({ total: 4, limit: 2, offset: 0 });
    expect([...page1.body.items, ...page2.body.items]).toEqual(all.body.items);
    expect((await api(t, 'GET', `/tasks/${task.id}/history?limit=200`, member.l)).status).toBe(200);
    for (const q of ['limit=201', 'limit=0', 'offset=-1', 'limit=x', 'entityType=task']) {
      expectProblem(
        await api(t, 'GET', `/tasks/${task.id}/history?${q}`, member.l),
        400,
        'VALIDATION_FAILED',
      );
    }
  });

  it('メンバーでない・存在しない・UUID でない・削除済みは、すべて同じ 404', async () => {
    const task = await mk(project, member);
    const gone = await mk(project, member);
    expect((await api(t, 'DELETE', `/tasks/${gone.id}?version=1`, admin.l)).status).toBe(204);
    expectProblem(await api(t, 'GET', `/tasks/${task.id}/history`, outsider.l), 404, 'NOT_FOUND');
    expectProblem(await api(t, 'GET', `/tasks/${NO_SUCH}/history`, member.l), 404, 'NOT_FOUND');
    expectProblem(await api(t, 'GET', '/tasks/not-a-uuid/history', member.l), 404, 'NOT_FOUND');
    // 削除済みは、メンバーにも管理者にも 404（削除済みを含む履歴は #40）
    expectProblem(await api(t, 'GET', `/tasks/${gone.id}/history`, member.l), 404, 'NOT_FOUND');
    expectProblem(await api(t, 'GET', `/tasks/${gone.id}/history`, admin.l), 404, 'NOT_FOUND');
    // 範囲の外の人は、削除済みでも存在しなくても同じ応答（404 の本文も同じ形）
    const a = await api(t, 'GET', `/tasks/${gone.id}/history`, outsider.l);
    const b = await api(t, 'GET', `/tasks/${NO_SUCH}/history`, outsider.l);
    expect(a.status).toBe(b.status);
    expect(a.body.code).toBe(b.body.code);
    // 管理者は、削除されていないタスクならどのプロジェクトでも読める
    const other = await mk(otherProject, admin);
    expect((await api(t, 'GET', `/tasks/${other.id}/history`, admin.l)).status).toBe(200);
    expectProblem(await api(t, 'GET', `/tasks/${other.id}/history`, member.l), 404, 'NOT_FOUND');
  });

  it('別のタスク・工程の履歴は混ざらない', async () => {
    const a = await mk(project, member);
    const b = await mk(project, member);
    const r = await api(t, 'GET', `/tasks/${a.id}/history`, member.l);
    expect((r.body.items as Entry[]).every((i) => i.entity.id === a.id)).toBe(true);
    expect(r.body.total).toBe(1);
    expect(b.id).not.toBe(a.id);
  });
});

describe('#40 GET /projects/{id}/history', () => {
  it('管理者だけ（担当者・閲覧者は 403）。存在しない・UUID でないプロジェクトは 404', async () => {
    for (const who of [member, viewer, outsider]) {
      expectProblem(await api(t, 'GET', `/projects/${project}/history`, who.l), 403, 'FORBIDDEN');
    }
    expectProblem(await api(t, 'GET', `/projects/${NO_SUCH}/history`, admin.l), 404, 'NOT_FOUND');
    expectProblem(await api(t, 'GET', '/projects/x/history', admin.l), 404, 'NOT_FOUND');
  });

  it('削除済みタスクの登録・変更・削除を含む。範囲はそのプロジェクトだけ', async () => {
    const pid = await newProject([member]);
    const task = await mk(pid, member);
    const upd = await api(t, 'PATCH', `/tasks/${task.id}`, member.l, {
      version: 1,
      name: '削除前',
    });
    expect(upd.status).toBe(200);
    expect((await api(t, 'DELETE', `/tasks/${task.id}?version=2`, admin.l)).status).toBe(204);
    const foreign = await mk(otherProject, admin);

    const r = await api(t, 'GET', `/projects/${pid}/history`, admin.l);
    expect(r.status).toBe(200);
    const items = r.body.items as Entry[];
    expect(items.map((i) => i.operation)).toEqual(['delete', 'update', 'create']);
    expect(items.every((i) => i.entity.id === task.id)).toBe(true);
    expect(items[0]).toMatchObject({ operation: 'delete', oldValue: '削除前', newValue: null });
    expect(items[0]!.entity.name).toBe('削除前'); // 削除済みでも名前を保持
    expect(r.body.total).toBe(3);
    // 別のプロジェクトの履歴は混ざらない
    expect(JSON.stringify(r.body)).not.toContain(foreign.id);
    // そのタスクの履歴を #39 で見ようとしても 404（削除済み）
    expectProblem(await api(t, 'GET', `/tasks/${task.id}/history`, admin.l), 404, 'NOT_FOUND');
  });

  it('工程の登録・名前の変更・削除が出る。entity.name は現在の名前', async () => {
    const pid = await newProject([]);
    const proc = await api(t, 'POST', `/projects/${pid}/processes`, admin.l, { name: '旧工程名' });
    expect(proc.status).toBe(201);
    const ren = await api(t, 'PATCH', `/processes/${proc.body.id}`, admin.l, {
      version: proc.body.version,
      name: '新工程名',
    });
    expect(ren.status, JSON.stringify(ren.body)).toBe(200);
    const r = await api(t, 'GET', `/projects/${pid}/history?entityType=process`, admin.l);
    const items = r.body.items as Entry[];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      operation: 'update',
      field: 'name',
      oldValue: '旧工程名',
      newValue: '新工程名',
      entity: { type: 'process', id: proc.body.id, name: '新工程名' },
    });
    expect(items[1]).toMatchObject({ operation: 'create', newValue: '旧工程名' });
    const tasksOnly = await api(t, 'GET', `/projects/${pid}/history?entityType=task`, admin.l);
    expect(tasksOnly.body).toMatchObject({ items: [], total: 0 });
  });

  it('絞り込み：taskId・operation・from・to（日本時間の日付。両端を含む）', async () => {
    const pid = await newProject([member]);
    const a = await mk(pid, member);
    const b = await mk(pid, member);
    await api(t, 'PATCH', `/tasks/${a.id}`, member.l, { version: 1, name: 'A2' });
    const q = (s: string) => api(t, 'GET', `/projects/${pid}/history?${s}`, admin.l);

    expect((await q(`taskId=${a.id}`)).body.total).toBe(2);
    expect((await q(`taskId=${b.id}`)).body.total).toBe(1);
    expect((await q(`taskId=${NO_SUCH}`)).body.total).toBe(0);
    expect((await q('operation=update')).body.total).toBe(1);
    expect((await q('operation=create')).body.total).toBe(2);
    expect((await q('operation=import')).body.total).toBe(0);
    expect((await q('operation=update&taskId=' + b.id)).body.total).toBe(0);

    // 今日の履歴は、from=today・to=today の両端を含む範囲に入る
    expect((await q(`from=${today}&to=${today}`)).body.total).toBe(3);
    expect((await q(`from=${addDaysToDateOnly(today, -1)}`)).body.total).toBe(3);
    expect((await q(`to=${addDaysToDateOnly(today, 1)}`)).body.total).toBe(3);
    expect((await q(`from=${addDaysToDateOnly(today, 1)}`)).body.total).toBe(0);
    expect((await q(`to=${addDaysToDateOnly(today, -1)}`)).body.total).toBe(0);
  });

  it('入力の検査：未知の値・日付の前後・limit の上限は 400', async () => {
    const bad = [
      'entityType=project',
      'operation=purge',
      'taskId=x',
      'from=2026-02-30',
      'from=2026-11-02&to=2026-11-01',
      'limit=201',
      'sort=id',
    ];
    for (const q of bad) {
      expectProblem(
        await api(t, 'GET', `/projects/${project}/history?${q}`, admin.l),
        400,
        'VALIDATION_FAILED',
      );
    }
  });

  it('ページ：新しい順に offset・limit で続きが取れる', async () => {
    const pid = await newProject([member]);
    for (let i = 0; i < 3; i++) await mk(pid, member);
    const all = await api(t, 'GET', `/projects/${pid}/history`, admin.l);
    const p1 = await api(t, 'GET', `/projects/${pid}/history?limit=2`, admin.l);
    const p2 = await api(t, 'GET', `/projects/${pid}/history?limit=2&offset=2`, admin.l);
    expect(all.body.total).toBe(3);
    expect([...p1.body.items, ...p2.body.items]).toEqual(all.body.items);
    expect(p2.body.items).toHaveLength(1);
  });

  it('未ログインは 401', async () => {
    expectProblem(
      await api(t, 'GET', `/projects/${project}/history`, null),
      401,
      'UNAUTHENTICATED',
    );
    expectProblem(await api(t, 'GET', `/tasks/${NO_SUCH}/history`, null), 401, 'UNAUTHENTICATED');
  });
});
