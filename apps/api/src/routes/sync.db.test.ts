/**
 * 変更確認 API（#57 GET /sync。DES-061）の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 実行：pnpm --filter @app/api test:db
 *
 * 確かめること：差分（変更・削除・工程・プロジェクト・メンバー・全体）、範囲の外を件数・cursor にも出さないこと
 * （NFR-010）、`since` の検査、reset、overflow、無操作の判定を延ばさないこと。
 * ほかの試験の行が混ざっても崩れないよう、自分が作った ID が「含まれる・含まれない」で確かめる。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYNC_TASK_OVERFLOW } from '@app/shared';
import { call, createTestApp, type TestApp } from '../test-support/db-app.js';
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
let member: Actor; // P1 のメンバー
let outsider: Actor; // P2 だけのメンバー
const projectIds: string[] = [];
const noticeIds: string[] = [];
let p1: string;
let p2: string;
const NO_SUCH = '00000000-0000-4000-8000-000000000000';

async function newProject(members: Actor[]): Promise<string> {
  const categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
  const r = await api(t, 'POST', '/projects', admin.l, {
    name: uniqueName('同期試験'),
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

async function mkTask(projectId: string): Promise<string> {
  const r = await api(t, 'POST', '/tasks', admin.l, { projectId, name: uniqueName('T') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

/** いまの最新の変更番号（認証済みなら誰でも読める cursor）。 */
async function currentCursor(): Promise<number> {
  // 軽い API（#44 の設定）で取る。重い #42 を使わない（RV4-019）。
  const r = await api(t, 'GET', '/settings', admin.l);
  expect(r.status).toBe(200);
  return r.body.cursor as number;
}

/** 無操作で失効する時刻（最後の操作から60分。応答の時刻は秒までなので、ミリ秒は切り捨てる）。 */
const idleEnd = (last: Date): number => Math.floor((last.getTime() + 60 * 60_000) / 1000) * 1000;

const sync = (who: Actor, since: number, query = '') =>
  api(t, 'GET', `/sync?since=${since}${query}`, who.l);

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  outsider = await newUser(t, 'member');
  p1 = await newProject([member]);
  p2 = await newProject([outsider]);
});

afterAll(async () => {
  await t.owner.task.deleteMany({ where: { projectId: { in: projectIds } } });
  // 作ったプロジェクトは、試験の後にアーカイブして一覧・ダッシュボードから外す（物理削除は履歴・メンバーの外部キーで不可。RV4-019）。
  await t.owner.project.updateMany({
    where: { id: { in: projectIds }, isArchived: false },
    data: { isArchived: true, archivedAt: new Date() },
  });
  await t.owner.notice.deleteMany({ where: { id: { in: noticeIds } } });
  await t.close();
});

describe('#57 GET /sync：応答の形と基本', () => {
  it('変更がなければ空の差分。cursor・today・buildId・sessionIdleExpiresAt を返す', async () => {
    const since = await currentCursor();
    const r = await sync(member, since);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      cursor: since,
      reset: false,
      buildId: 'test',
      changes: {
        tasks: { changed: [], deleted: [], overflow: false },
        processes: { changed: [], deleted: [] },
        projects: { changed: [] },
        members: { changedProjectIds: [], mine: false },
        global: [],
      },
    });
    expect(r.body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.body.sessionIdleExpiresAt).toMatch(/\+09:00$/);
  });

  it('タスクの登録・更新は changed、削除は deleted（メンバー・管理者に見え、メンバーでない人には見えない）', async () => {
    const since = await currentCursor();
    const created = await mkTask(p1);
    const other = await mkTask(p2);
    for (const who of [member, admin]) {
      const r = await sync(who, since);
      expect(r.body.changes.tasks.changed, who.user.id).toContain(created);
      expect(r.body.changes.tasks.deleted).not.toContain(created);
    }
    // メンバーでないプロジェクトのタスクは、ID も出ない
    expect((await sync(member, since)).body.changes.tasks.changed).not.toContain(other);
    expect((await sync(outsider, since)).body.changes.tasks.changed).not.toContain(created);
    expect((await sync(outsider, since)).body.changes.tasks.changed).toContain(other);

    // 削除
    const since2 = await currentCursor();
    const del = await api(t, 'DELETE', `/tasks/${created}?version=1`, admin.l);
    expect(del.status).toBe(204);
    for (const who of [member, admin]) {
      const r = await sync(who, since2);
      expect(r.body.changes.tasks.deleted).toContain(created);
      expect(r.body.changes.tasks.changed).not.toContain(created);
    }
    const out = await sync(outsider, since2);
    expect(out.body.changes.tasks.deleted).not.toContain(created);
  });

  it('工程の作成は changed、削除は deleted。メンバーでない人には出ない', async () => {
    const since = await currentCursor();
    const proc = await api(t, 'POST', `/projects/${p1}/processes`, admin.l, { name: '同期工程' });
    expect(proc.status).toBe(201);
    const id = proc.body.id as string;
    expect((await sync(member, since)).body.changes.processes.changed).toContain(id);
    expect((await sync(outsider, since)).body.changes.processes.changed).not.toContain(id);

    const since2 = await currentCursor();
    const del = await api(t, 'DELETE', `/processes/${id}?version=${proc.body.version}`, admin.l);
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    const r = await sync(member, since2);
    expect(r.body.changes.processes.deleted).toContain(id);
    expect(r.body.changes.processes.changed).not.toContain(id);
    expect((await sync(outsider, since2)).body.changes.processes.deleted).not.toContain(id);
  });

  it('プロジェクトの変更（アーカイブ）は projects.changed。メンバーでない人には出ない', async () => {
    const pid = await newProject([member]);
    const since = await currentCursor();
    const arch = await api(t, 'POST', `/projects/${pid}/archive`, admin.l, { version: 1 });
    expect(arch.status).toBe(200);
    expect((await sync(member, since)).body.changes.projects.changed).toContain(pid);
    expect((await sync(admin, since)).body.changes.projects.changed).toContain(pid);
    expect((await sync(outsider, since)).body.changes.projects.changed).not.toContain(pid);
  });
});

describe('#57 メンバーの変更（members）', () => {
  it('自分が追加される：mine=true と changedProjectIds。ほかのメンバーは changedProjectIds だけ', async () => {
    const pid = await newProject([member]);
    const since = await currentCursor();
    const added = await api(t, 'POST', `/projects/${pid}/members`, admin.l, {
      userId: outsider.user.id,
    });
    expect([200, 201]).toContain(added.status);
    const mine = await sync(outsider, since);
    expect(mine.body.changes.members).toEqual({ changedProjectIds: [pid], mine: true });
    const other = await sync(member, since);
    expect(other.body.changes.members).toEqual({ changedProjectIds: [pid], mine: false });
    // 管理者：全プロジェクトが見えるので mine は false（所属の増減で見え方が変わらない）
    expect((await sync(admin, since)).body.changes.members).toMatchObject({
      changedProjectIds: [pid],
      mine: false,
    });
  });

  it('自分が外される：mine=true だけ。そのプロジェクトの ID・除外前のタスクの deleted は返さない', async () => {
    const pid = await newProject([member, outsider]);
    const task = await mkTask(pid);
    const since = await currentCursor();
    const removed = await api(t, 'DELETE', `/projects/${pid}/members/${outsider.user.id}`, admin.l);
    expect(removed.status).toBe(204);
    const r = await sync(outsider, since);
    expect(r.body.changes.members).toEqual({ changedProjectIds: [], mine: true });
    expect(r.body.changes.tasks).toEqual({ changed: [], deleted: [], overflow: false });
    expect(r.body.changes.projects.changed).not.toContain(pid);
    expect(JSON.stringify(r.body)).not.toContain(pid);
    expect(JSON.stringify(r.body)).not.toContain(task);
    // 残るメンバーには、そのプロジェクトのメンバーの変更として届く
    expect((await sync(member, since)).body.changes.members).toEqual({
      changedProjectIds: [pid],
      mine: false,
    });
  });

  it('メンバーでないプロジェクトのメンバーの変更は、他の人に見えない', async () => {
    const pid = await newProject([]);
    const since = await currentCursor();
    await api(t, 'POST', `/projects/${pid}/members`, admin.l, { userId: member.user.id });
    const r = await sync(outsider, since);
    expect(r.body.changes.members).toEqual({ changedProjectIds: [], mine: false });
  });
});

describe('#57 全体に関わる変更（global）', () => {
  it('お知らせの登録は notices、利用者の作成は users。ほかの名前は入らない', async () => {
    const since = await currentCursor();
    const notice = await api(t, 'POST', '/notices', admin.l, {
      body: '同期の試験',
      displayFrom: new Date(Date.now() - 3_600_000).toISOString(),
      displayUntil: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(notice.status, JSON.stringify(notice.body)).toBe(201);
    noticeIds.push(notice.body.notice.id as string);
    const r = await sync(outsider, since);
    expect(r.body.changes.global).toEqual(['notices']);

    const since2 = await currentCursor();
    await newUser(t, 'viewer');
    expect((await sync(member, since2)).body.changes.global).toEqual(['users']);
  });

  it('状態の設定の変更は statuses（全員に届く）', async () => {
    const since = await currentCursor();
    // 状態を1つ、版だけ進める（名前・順序は変えない）：変更番号は進む
    const status = await t.owner.status.findFirstOrThrow({
      where: { deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    await t.owner.$executeRaw`UPDATE statuses SET updated_at = now() WHERE id = ${status.id}::uuid`;
    expect((await sync(member, since)).body.changes.global).toEqual(['statuses']);
  });
});

describe('#57 範囲の外を件数・cursor に出さない（NFR-010）', () => {
  /** 試験の速さのために DB へ直接たくさん作る（トリガーが変更番号を付ける）。 */
  async function bulkTasks(projectId: string, n: number): Promise<void> {
    const status = await t.owner.status.findFirstOrThrow({
      where: { deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    await t.owner.task.createMany({
      data: Array.from({ length: n }, (_, i) => ({
        projectId,
        name: `大量${i}`,
        statusId: status.id,
        sortKey: 'a0',
        createdById: admin.user.id,
        updatedById: admin.user.id,
      })),
    });
  }

  it('範囲の外のプロジェクトの変更が 501 件あっても、メンバーの overflow は立たず ID も出ない', async () => {
    const pid = await newProject([]); // 担当者はメンバーでない
    const since = await currentCursor();
    await bulkTasks(pid, SYNC_TASK_OVERFLOW + 1);
    const r = await sync(member, since);
    expect(r.body.changes.tasks).toEqual({ changed: [], deleted: [], overflow: false });
    // 管理者には見えるので overflow
    const a = await sync(admin, since);
    expect(a.body.changes.tasks).toEqual({ changed: [], deleted: [], overflow: true });
  });

  it('範囲の中の変更が 501 件なら overflow（changed・deleted は空）。500 件ちょうどは ID を返す', async () => {
    const pid = await newProject([member]);
    const since = await currentCursor();
    await bulkTasks(pid, SYNC_TASK_OVERFLOW);
    const exact = await sync(member, since, `&projectId=${pid}`);
    expect(exact.body.changes.tasks.overflow).toBe(false);
    expect(exact.body.changes.tasks.changed).toHaveLength(SYNC_TASK_OVERFLOW);
    await bulkTasks(pid, 1);
    const over = await sync(member, since, `&projectId=${pid}`);
    expect(over.body.changes.tasks).toEqual({ changed: [], deleted: [], overflow: true });
  });

  it('メンバーでない projectId は 404（存在しない ID と同じ）。メンバーのものだけに絞れる', async () => {
    const since = await currentCursor();
    const inP1 = await mkTask(p1);
    const inP2 = await mkTask(p2);
    expectProblem(await sync(member, since, `&projectId=${p2}`), 404, 'NOT_FOUND');
    expectProblem(await sync(member, since, `&projectId=${NO_SUCH}`), 404, 'NOT_FOUND');
    // 1つでもメンバーでなければ 404
    expectProblem(await sync(member, since, `&projectId=${p1}&projectId=${p2}`), 404, 'NOT_FOUND');
    const r = await sync(admin, since, `&projectId=${p1}`);
    expect(r.body.changes.tasks.changed).toContain(inP1);
    expect(r.body.changes.tasks.changed).not.toContain(inP2);
  });

  it('メンバーでない人の応答は、ほかのプロジェクトの活動が多くても、空の差分と同じ形・同じ大きさ', async () => {
    const since = await currentCursor();
    await mkTask(p1);
    const quiet = await sync(outsider, since);
    expect(quiet.body.changes.tasks).toEqual({ changed: [], deleted: [], overflow: false });
    expect(quiet.body.changes.processes).toEqual({ changed: [], deleted: [] });
    expect(quiet.body.changes.projects).toEqual({ changed: [] });
    expect(quiet.body.changes.members).toEqual({ changedProjectIds: [], mine: false });
  });
});

describe('#57 入力の検査・reset・操作に数えない', () => {
  it('since は必須。負・小数・文字は 400 VALIDATION_FAILED。未知のクエリも 400', async () => {
    expectProblem(await api(t, 'GET', '/sync', member.l), 400, 'VALIDATION_FAILED');
    for (const since of ['-1', '1.5', 'abc', '']) {
      const r = await api(t, 'GET', `/sync?since=${since}`, member.l);
      expectProblem(r, 400, 'VALIDATION_FAILED');
      expect(r.body.errors[0].field).toBe('since');
    }
    expectProblem(await api(t, 'GET', '/sync?since=0&x=1', member.l), 400, 'VALIDATION_FAILED');
    expectProblem(
      await api(t, 'GET', '/sync?since=0&projectId=x', member.l),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('since が最新より大きければ reset=true（差分は空。cursor は現在の値）', async () => {
    const cursor = await currentCursor();
    await mkTask(p1);
    const r = await sync(member, cursor + 1_000_000);
    expect(r.status).toBe(200);
    expect(r.body.reset).toBe(true);
    expect(r.body.cursor).toBeGreaterThanOrEqual(cursor);
    expect(r.body.cursor).toBeLessThan(cursor + 1_000_000);
    expect(r.body.changes.tasks).toEqual({ changed: [], deleted: [], overflow: false });
    expect(r.body.changes.global).toEqual([]);
    // 最新と同じ since は reset ではない
    expect((await sync(member, r.body.cursor as number)).body.reset).toBe(false);
  });

  it('GET /sync は無操作の判定を延ばさない（last_activity_at が変わらない）。sessionIdleExpiresAt は最後の操作から60分', async () => {
    const u = await newUser(t, 'member');
    const old = new Date(Date.now() - 10 * 60_000); // 10分前の最後の操作（60秒の間引きより古い）
    await t.owner.session.updateMany({
      where: { userId: u.user.id },
      data: { lastActivityAt: old },
    });
    const r = await sync(u, await currentCursor());
    expect(r.status).toBe(200);
    const after = await t.owner.session.findFirstOrThrow({ where: { userId: u.user.id } });
    expect(after.lastActivityAt.getTime()).toBe(old.getTime());
    expect(Date.parse(r.body.sessionIdleExpiresAt as string)).toBe(idleEnd(old));

    // 比較：操作に数える要求（一覧）は延ばす
    expect((await api(t, 'GET', '/tasks', u.l)).status).toBe(200);
    const touched = await t.owner.session.findFirstOrThrow({ where: { userId: u.user.id } });
    expect(touched.lastActivityAt.getTime()).toBeGreaterThan(old.getTime());
    const r2 = await sync(u, await currentCursor());
    expect(Date.parse(r2.body.sessionIdleExpiresAt as string)).toBe(
      idleEnd(touched.lastActivityAt),
    );
  });

  it('未ログインは 401', async () => {
    expectProblem(await api(t, 'GET', '/sync?since=0', null), 401, 'UNAUTHENTICATED');
  });
});

describe('RV4-001：X-Background-Refresh の印は、GET だけを「操作に数えない」', () => {
  const OLD_MS = 10 * 60_000; // 60秒の間引きより古い最後の操作
  const lastActivity = async (u: Actor): Promise<number> =>
    (
      await t.owner.session.findFirstOrThrow({ where: { userId: u.user.id } })
    ).lastActivityAt.getTime();
  const age = async (u: Actor): Promise<number> => {
    const old = new Date(Date.now() - OLD_MS);
    await t.owner.session.updateMany({
      where: { userId: u.user.id },
      data: { lastActivityAt: old },
    });
    return old.getTime();
  };
  const get = (u: Actor, url: string, headers?: Record<string, string>) =>
    call(t, {
      method: 'GET',
      url: `/api/v1${url}`,
      sid: u.l.sid,
      csrf: u.l.csrf,
      ...(headers ? { headers } : {}),
    });
  const BG = { 'x-background-refresh': '1' };

  it('印つきの GET は last_activity_at を変えず、印なしの GET は変える', async () => {
    const u = await newUser(t, 'member');
    const old = await age(u);
    expect((await get(u, '/tasks', BG)).status).toBe(200);
    expect(await lastActivity(u)).toBe(old);
    expect((await get(u, '/tasks')).status).toBe(200);
    expect(await lastActivity(u)).toBeGreaterThan(old);
  });

  it('印の値が 1 以外なら無視する（数える）', async () => {
    const u = await newUser(t, 'member');
    const old = await age(u);
    expect((await get(u, '/tasks', { 'x-background-refresh': '0' })).status).toBe(200);
    expect(await lastActivity(u)).toBeGreaterThan(old);
  });

  it('GET 以外では印を無視する（変更を起こす要求は数える）', async () => {
    const u = await newUser(t, 'member');
    const old = await age(u);
    const r = await call(t, {
      method: 'POST',
      url: '/api/v1/tasks',
      sid: u.l.sid,
      csrf: u.l.csrf,
      headers: BG,
      body: { projectId: p1, name: uniqueName('印') },
    });
    expect([201, 404]).toContain(r.status); // 担当者は p1 のメンバーでなくてもよい（数えるかだけを見る）
    expect(await lastActivity(u)).toBeGreaterThan(old);
  });

  it('GET /auth/session は印があっても数える（ログイン期限の予告の［続ける］。明示の always）', async () => {
    const u = await newUser(t, 'member');
    const old = await age(u);
    expect((await get(u, '/auth/session', BG)).status).toBe(200);
    expect(await lastActivity(u)).toBeGreaterThan(old);
  });
});
