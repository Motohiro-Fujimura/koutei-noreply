/**
 * ガント（#42）・ダッシュボード（#43）の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 実行：pnpm --filter @app/api test:db
 * ほかの試験の行が混ざらないよう、基本は `projectId` で自分のプロジェクトに絞って確かめる。
 * 範囲（メンバーのプロジェクトだけ）の試験は、絞らずに「自分の行が含まれる・含まれない」で確かめる。
 */
import { randomUUID } from 'node:crypto';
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
let other: Actor; // 同じプロジェクトのメンバー（担当者の絞り込み用）
let outsider: Actor;
let todo: { id: string; name: string; isDone: boolean };
let done: { id: string; name: string; isDone: boolean };
const projectIds: string[] = [];
const NO_SUCH = '00000000-0000-4000-8000-000000000000';
const today = todayInJst(new Date());
const day = (n: number): string => addDaysToDateOnly(today, n);

async function newProject(members: Actor[], name = uniqueName('ビュー試験')): Promise<string> {
  const categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
  const r = await api(t, 'POST', '/projects', admin.l, { name, categoryId });
  expect(r.status).toBe(201);
  const id = r.body.id as string;
  projectIds.push(id);
  for (const m of members) {
    const added = await api(t, 'POST', `/projects/${id}/members`, admin.l, { userId: m.user.id });
    expect([200, 201]).toContain(added.status);
  }
  return id;
}

async function mk(projectId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await api(t, 'POST', '/tasks', admin.l, {
    projectId,
    name: uniqueName('T'),
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

async function mkProcess(projectId: string, name: string): Promise<string> {
  const r = await api(t, 'POST', `/projects/${projectId}/processes`, admin.l, { name });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

const idsOf = (items: { id: string }[]): string[] => items.map((i) => i.id);

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  other = await newUser(t, 'member');
  outsider = await newUser(t, 'member');
  const statuses = await t.owner.status.findMany({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, isDone: true },
  });
  // 登録で状態を省略すると先頭の状態になる（REQ-016）。先頭は未完了、完了扱いは別にある前提。
  todo = statuses[0]!;
  done = statuses.find((s) => s.isDone)!;
  expect(todo.isDone, '先頭の状態は未完了').toBe(false);
  expect(done, '完了扱いの状態がある').toBeDefined();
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

describe('#42 GET /views/gantt', () => {
  it('並び：工程の並び順 → 工程なしは末尾 → 予定開始日（空は末尾）→ 予定終了日 → 登録順。応答の形', async () => {
    const pid = await newProject([member]);
    const pA = await mkProcess(pid, '工程A');
    const pB = await mkProcess(pid, '工程B');
    const noProc = await mk(pid, { name: '工程なし', plannedStartDate: day(-5) });
    const b1 = await mk(pid, { processId: pB, plannedStartDate: day(1), plannedEndDate: day(2) });
    const a2 = await mk(pid, { processId: pA, plannedStartDate: day(3), plannedEndDate: day(9) });
    const a1b = await mk(pid, { processId: pA, plannedStartDate: day(2), plannedEndDate: day(8) });
    const a1a = await mk(pid, { processId: pA, plannedStartDate: day(2), plannedEndDate: day(4) });
    const aNull = await mk(pid, { processId: pA }); // 日付なしは末尾
    const aEndOnly = await mk(pid, { processId: pA, plannedEndDate: day(1) }); // 開始が空は後
    const r = await api(t, 'GET', `/views/gantt?projectId=${pid}`, member.l);
    expect(r.status).toBe(200);
    expect(idsOf(r.body.items)).toEqual([a1a, a1b, a2, aEndOnly, aNull, b1, noProc]);
    expect(r.body.processes.map((p: { name: string }) => p.name)).toEqual(['工程A', '工程B']);
    expect(r.body.processes[0]).toMatchObject({ id: pA, projectId: pid, sortOrder: 1 });
    expect(r.body.items[0]).toMatchObject({
      id: a1a,
      version: 1,
      projectId: pid,
      projectIsArchived: false,
      processId: pA,
      plannedStartDate: day(2),
      plannedEndDate: day(4),
      status: { id: todo.id, name: todo.name, isDone: false },
      progress: 0,
      plannedAssignee: null,
    });
    expect(Object.keys(r.body.items[0]).sort()).toEqual(
      [
        'id',
        'version',
        'projectId',
        'projectName',
        'projectIsArchived',
        'order',
        'processId',
        'name',
        'plannedStartDate',
        'plannedEndDate',
        'status',
        'progress',
        'plannedAssignee',
      ].sort(),
    );
    expect(r.body).toMatchObject({ today, dueSoonDays: expect.any(Number) });
    expect(typeof r.body.cursor).toBe('number');
  });

  it('プロジェクトは名前順（日本語の照合順序）。複数プロジェクトの工程は、その並びで返る', async () => {
    // プロジェクトは消さずに残り、名前は一意のため UUID 全体を使う（4 文字だと残った行と重なりうる。BUG-003）
    const tag = randomUUID();
    const second = await newProject([member], `い-${tag}`);
    const first = await newProject([member], `あ-${tag}`);
    const t1 = await mk(second);
    const t2 = await mk(first);
    await mkProcess(second, '後の工程');
    const p2 = await mkProcess(first, '先の工程');
    const r = await api(t, 'GET', `/views/gantt?projectId=${first}&projectId=${second}`, member.l);
    expect(idsOf(r.body.items)).toEqual([t2, t1]);
    expect(r.body.processes[0].id).toBe(p2);
    expect(r.body.processes.map((p: { projectId: string }) => p.projectId)).toEqual([
      first,
      second,
    ]);
  });

  it('範囲：メンバーのプロジェクトだけ。メンバーでない projectId は 404。削除済みは含まない', async () => {
    const mine = await newProject([member]);
    const theirs = await newProject([outsider]);
    const a = await mk(mine);
    const b = await mk(theirs);
    const gone = await mk(mine);
    expect((await api(t, 'DELETE', `/tasks/${gone}?version=1`, admin.l)).status).toBe(204);

    const asMember = await api(t, 'GET', '/views/gantt', member.l);
    const ids = idsOf(asMember.body.items);
    expect(ids).toContain(a);
    expect(ids).not.toContain(b);
    expect(ids).not.toContain(gone);
    // 工程も、範囲の外のプロジェクトのものは出ない
    expect(
      asMember.body.processes.every((p: { projectId: string }) => p.projectId !== theirs),
    ).toBe(true);

    expectProblem(
      await api(t, 'GET', `/views/gantt?projectId=${theirs}`, member.l),
      404,
      'NOT_FOUND',
    );
    expectProblem(
      await api(t, 'GET', `/views/gantt?projectId=${NO_SUCH}`, member.l),
      404,
      'NOT_FOUND',
    );
    expectProblem(
      await api(t, 'GET', `/views/gantt?projectId=${mine}&projectId=${theirs}`, member.l),
      404,
      'NOT_FOUND',
    );
    const asAdmin = await api(t, 'GET', '/views/gantt', admin.l);
    expect(idsOf(asAdmin.body.items)).toEqual(expect.arrayContaining([a, b]));
  });

  it('アーカイブ中のプロジェクトは、projectId を指定しなければ含まない（includeArchived か projectId で含む）', async () => {
    const pid = await newProject([member]);
    const task = await mk(pid);
    expect((await api(t, 'POST', `/projects/${pid}/archive`, admin.l, { version: 1 })).status).toBe(
      200,
    );
    expect(idsOf((await api(t, 'GET', '/views/gantt', member.l)).body.items)).not.toContain(task);
    expect(
      idsOf((await api(t, 'GET', '/views/gantt?includeArchived=true', member.l)).body.items),
    ).toContain(task);
    expect(
      idsOf((await api(t, 'GET', `/views/gantt?projectId=${pid}`, member.l)).body.items),
    ).toEqual([task]);
    // アーカイブ中のプロジェクトの棒は、画面が閲覧だけにできるよう印を返す（RV4-007）
    const archived = await api(t, 'GET', `/views/gantt?projectId=${pid}`, member.l);
    expect(archived.body.items[0].projectIsArchived).toBe(true);
  });

  it('共通の絞り込み：statusId・mine・予定担当者・due。sort・limit は 400', async () => {
    const pid = await newProject([member, other]);
    const overdue = await mk(pid, { plannedEndDate: day(-1), plannedAssigneeId: member.user.id });
    const inDone = await mk(pid, { plannedEndDate: day(-1), statusId: done.id });
    const unassigned = await mk(pid, { plannedEndDate: day(30), plannedAssigneeId: other.user.id });
    const q = (s: string) => api(t, 'GET', `/views/gantt?projectId=${pid}&${s}`, member.l);
    expect(idsOf((await q(`statusId=${done.id}`)).body.items)).toEqual([inDone]);
    expect(idsOf((await q('mine=true')).body.items)).toEqual([overdue]);
    expect(idsOf((await q(`plannedAssigneeId=${other.user.id}`)).body.items)).toEqual([unassigned]);
    expect(idsOf((await q('due=overdue')).body.items)).toEqual([overdue]); // 完了扱いは期限切れにならない
    for (const bad of ['sort=name:asc', 'limit=10', 'offset=0']) {
      expectProblem(await q(bad), 400, 'VALIDATION_FAILED');
    }
  });

  it('担当者付きの棒は予定担当者を返す', async () => {
    const pid = await newProject([member]);
    await mk(pid, { plannedAssigneeId: member.user.id });
    const r = await api(t, 'GET', `/views/gantt?projectId=${pid}`, member.l);
    expect(r.body.items[0].plannedAssignee).toEqual({
      id: member.user.id,
      displayName: member.user.displayName,
    });
  });
});

describe('RV4-005：登録順は seq（同じ時刻に作った行でも、作った順）', () => {
  it('1回の文で作った行（created_at が同じ）も、一覧の No.・ガントの同順位が作った順になる', async () => {
    const pid = await newProject([member]);
    const names = ['い', 'あ', 'う', 'え', 'お', 'か'].map((n) => `${n}-${uniqueName('S')}`);
    await t.owner.task.createMany({
      data: names.map((name) => ({
        projectId: pid,
        name,
        statusId: todo.id,
        sortKey: 'a0',
        createdById: admin.user.id,
        updatedById: admin.user.id,
      })),
    });
    const rows = await t.owner.task.findMany({
      where: { projectId: pid },
      orderBy: { seq: 'asc' },
    });
    expect(new Set(rows.map((r) => r.createdAt.getTime())).size).toBe(1); // 同じ時刻
    expect(rows.map((r) => r.name)).toEqual(names); // seq は作った順
    const list = await api(t, 'GET', `/tasks?projectId=${pid}`, member.l);
    expect(list.body.items.map((i: { name: string }) => i.name)).toEqual(names);
    expect(list.body.items.map((i: { no: number }) => i.no)).toEqual([1, 2, 3, 4, 5, 6]);
    const desc = await api(t, 'GET', `/tasks?projectId=${pid}&sort=no:desc`, member.l);
    expect(desc.body.items.map((i: { name: string }) => i.name)).toEqual([...names].reverse());
    const gantt = await api(t, 'GET', `/views/gantt?projectId=${pid}`, member.l);
    expect(gantt.body.items.map((i: { name: string }) => i.name)).toEqual(names);
    // SEC-095：全体共通の seq は返さず、応答の中の順位（0 始まり。seq の昇順）を返す。
    expect(gantt.body.items.every((i: Record<string, unknown>) => !('seq' in i))).toBe(true);
    const orders = gantt.body.items.map((i: { order: number }) => i.order);
    expect(orders).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('SEC-095：order は応答の中だけの順位。見えない範囲のタスクが間に入っても飛ばない（0 から連続）。表の並びと違っても seq の昇順', async () => {
    // 担当者の見える範囲は自分のプロジェクトだけ。間に、見えないプロジェクト（管理者だけが見える）のタスクを作る。
    const visibleA = await newProject([member], `Z-${uniqueName('見')}`);
    const hidden = await newProject([], uniqueName('隠'));
    const visibleB = await newProject([member], `A-${uniqueName('見')}`);
    const first = await mk(visibleA, { name: '先に登録' }); // seq が小さいが、プロジェクト名が後ろ
    await mk(hidden, { name: '見えない1' });
    await mk(hidden, { name: '見えない2' });
    const second = await mk(visibleB, { name: '後に登録' }); // seq が大きいが、プロジェクト名が前
    const r = await api(
      t,
      'GET',
      `/views/gantt?projectId=${visibleA}&projectId=${visibleB}`,
      member.l,
    );
    const items = r.body.items as { id: string; order: number }[];
    // 並びはプロジェクト名順（A- → Z-）。order は登録順（seq の昇順）の順位で、0 と 1（間の見えないタスクを数えない）。
    expect(idsOf(items)).toEqual([second, first]);
    expect(items.map((i) => i.order)).toEqual([1, 0]);
    // 管理者は見えないタスクも含めて見る（絞らない）が、順位は応答の中で 0 から連続する。
    const all = await api(
      t,
      'GET',
      `/views/gantt?projectId=${visibleA}&projectId=${hidden}&projectId=${visibleB}`,
      admin.l,
    );
    const orders = (all.body.items as { order: number }[])
      .map((i) => i.order)
      .sort((a, b) => a - b);
    expect(orders).toEqual([0, 1, 2, 3]);
  });
});

describe('#43 GET /views/dashboard', () => {
  it('期限切れ・期限間近：件数＝items の長さ、予定終了日の昇順。完了扱いは除く', async () => {
    const pid = await newProject([member, other]);
    const o2 = await mk(pid, { name: 'o2', plannedEndDate: day(-1) });
    const o1 = await mk(pid, {
      name: 'o1',
      plannedEndDate: day(-5),
      plannedAssigneeId: member.user.id,
    });
    await mk(pid, { name: '完了', plannedEndDate: day(-3), statusId: done.id });
    const first = await api(t, 'GET', `/views/dashboard?projectId=${pid}`, member.l);
    const days = first.body.dueSoonDays as number;
    const s1 = await mk(pid, { name: 's1', plannedEndDate: day(days) }); // 境界：今日＋N日は期限間近
    const s0 = await mk(pid, { name: 's0', plannedEndDate: day(0) }); // 今日は期限間近（切れていない）
    await mk(pid, { name: '遠い', plannedEndDate: day(days + 1) });
    await mk(pid, { name: '日付なし' });

    const r = await api(t, 'GET', `/views/dashboard?projectId=${pid}`, member.l);
    expect(r.status).toBe(200);
    expect(idsOf(r.body.overdue.items)).toEqual([o1, o2]);
    expect(r.body.overdue.count).toBe(2);
    expect(idsOf(r.body.dueSoon.items)).toEqual([s0, s1]);
    expect(r.body.dueSoon.count).toBe(2);
    expect(r.body.overdue.items[0]).toEqual({
      id: o1,
      project: { id: pid, name: expect.any(String) },
      name: 'o1',
      plannedEndDate: day(-5),
      status: { id: todo.id, name: todo.name, isDone: false },
      plannedAssignee: { id: member.user.id, displayName: member.user.displayName },
      actualAssignee: null,
    });
    expect(r.body).toMatchObject({ today, dueSoonDays: days });
  });

  it('プロジェクトごとの件数：taskCount・進捗率（単純平均を四捨五入）・overdueCount・状態別（0件を含み、合計＝taskCount）', async () => {
    const pid = await newProject([member]);
    const empty = await newProject([member]);
    await mk(pid, { progress: 40, plannedEndDate: day(-1) });
    await mk(pid, { progress: 41, statusId: done.id });
    await mk(pid, { progress: 0 });
    const gone = await mk(pid, { progress: 100 });
    expect((await api(t, 'DELETE', `/tasks/${gone}?version=1`, admin.l)).status).toBe(204);

    const r = await api(t, 'GET', `/views/dashboard?projectId=${pid}&projectId=${empty}`, member.l);
    const byId = new Map(r.body.projects.map((p: { id: string }) => [p.id, p]));
    const p = byId.get(pid) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(p).toMatchObject({ taskCount: 3, progressPercent: 27, overdueCount: 1 }); // (40+41+0)/3=27
    expect(p.category).toEqual({ id: expect.any(String), name: expect.any(String) });
    const total = p.statusCounts.reduce((a: number, s: { count: number }) => a + s.count, 0);
    expect(total).toBe(3);
    expect(p.statusCounts.find((s: { statusId: string }) => s.statusId === todo.id).count).toBe(2);
    expect(p.statusCounts.find((s: { statusId: string }) => s.statusId === done.id).count).toBe(1);
    // 有効なすべての状態が設定順に並ぶ（0件の状態も）
    const active = await t.owner.status.count({ where: { deletedAt: null } });
    expect(p.statusCounts).toHaveLength(active);
    // 0件のプロジェクトは進捗率 null（画面は「—」）
    expect(byId.get(empty)).toMatchObject({ taskCount: 0, progressPercent: null, overdueCount: 0 });
  });

  it('mine=true：自分が予定担当者または実担当者のタスクだけで、件数・一覧・進捗率・状態別を計算する', async () => {
    const pid = await newProject([member, other]);
    const mineP = await mk(pid, {
      plannedAssigneeId: member.user.id,
      plannedEndDate: day(-1),
      progress: 60,
    });
    const mineA = await mk(pid, {
      actualAssigneeId: member.user.id,
      plannedEndDate: day(-2),
      progress: 20,
    });
    await mk(pid, { plannedAssigneeId: other.user.id, plannedEndDate: day(-3), progress: 100 });
    const r = await api(t, 'GET', `/views/dashboard?projectId=${pid}&mine=true`, member.l);
    expect(idsOf(r.body.overdue.items)).toEqual([mineA, mineP]);
    const p = r.body.projects[0];
    expect(p).toMatchObject({ taskCount: 2, progressPercent: 40, overdueCount: 2 });
    const total = p.statusCounts.reduce((a: number, s: { count: number }) => a + s.count, 0);
    expect(total).toBe(2);
  });

  it('範囲：メンバーのプロジェクトだけ。メンバーでない projectId は 404。管理者は全部', async () => {
    const mine = await newProject([member]);
    const theirs = await newProject([outsider]);
    const a = await mk(mine, { plannedEndDate: day(-1) });
    const b = await mk(theirs, { plannedEndDate: day(-1) });
    const asMember = await api(t, 'GET', '/views/dashboard', member.l);
    expect(idsOf(asMember.body.overdue.items)).toContain(a);
    expect(idsOf(asMember.body.overdue.items)).not.toContain(b);
    expect(asMember.body.projects.map((p: { id: string }) => p.id)).toContain(mine);
    expect(asMember.body.projects.map((p: { id: string }) => p.id)).not.toContain(theirs);
    expect(asMember.body.overdue.count).toBe(asMember.body.overdue.items.length);
    expectProblem(
      await api(t, 'GET', `/views/dashboard?projectId=${theirs}`, member.l),
      404,
      'NOT_FOUND',
    );
    const asAdmin = await api(t, 'GET', '/views/dashboard', admin.l);
    expect(idsOf(asAdmin.body.overdue.items)).toEqual(expect.arrayContaining([a, b]));
  });

  it('アーカイブ中のプロジェクトは常に除く（projectId で指定しても。REQ-008）', async () => {
    const pid = await newProject([member]);
    const task = await mk(pid, { plannedEndDate: day(-1) });
    expect((await api(t, 'POST', `/projects/${pid}/archive`, admin.l, { version: 1 })).status).toBe(
      200,
    );
    for (const url of ['/views/dashboard', `/views/dashboard?projectId=${pid}`]) {
      const r = await api(t, 'GET', url, member.l);
      expect(r.status).toBe(200);
      expect(idsOf(r.body.overdue.items)).not.toContain(task);
      expect(r.body.projects.map((p: { id: string }) => p.id)).not.toContain(pid);
    }
  });

  it('projectId と mine 以外のクエリは 400', async () => {
    for (const q of [`statusId=${todo.id}`, 'due=overdue', 'includeArchived=true', 'limit=5']) {
      expectProblem(
        await api(t, 'GET', `/views/dashboard?${q}`, member.l),
        400,
        'VALIDATION_FAILED',
      );
    }
  });

  it('securityEvents：管理者の応答だけ（直近7日・新しい順）。担当者・閲覧者には含めない', async () => {
    const target = await newUser(t, 'member');
    const write = (event: string) =>
      t.owner.auditLog.create({
        data: {
          action: 'security.admin_event',
          result: 'success',
          actorUserId: admin.user.id,
          targetType: 'user',
          targetId: target.user.id,
          detail: { event },
        },
      });
    await write('admin_promoted');
    await write('mfa_reset');
    await write('not_a_known_event'); // 知らない種類は出さない
    const asAdmin = await api(t, 'GET', '/views/dashboard', admin.l);
    const events = asAdmin.body.securityEvents as { kind: string; targetUser: { id: string } }[];
    expect(Array.isArray(events)).toBe(true);
    const mine = events.filter((e) => e.targetUser.id === target.user.id);
    expect(mine.map((e) => e.kind)).toEqual(['mfa_reset', 'admin_promoted']); // 新しい順
    expect(mine[0]).toEqual({
      kind: 'mfa_reset',
      targetUser: { id: target.user.id, displayName: target.user.displayName },
      actor: { id: admin.user.id, displayName: admin.user.displayName },
      occurredAt: expect.stringMatching(/\+09:00$/),
    });
    for (const who of [member, outsider]) {
      const r = await api(t, 'GET', '/views/dashboard', who.l);
      expect(r.status).toBe(200);
      expect('securityEvents' in r.body).toBe(false);
    }
  });
});
