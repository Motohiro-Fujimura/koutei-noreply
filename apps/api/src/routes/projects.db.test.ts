/**
 * プロジェクト・メンバー API（API 4.3 #19〜#27）の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 実行：pnpm --filter @app/api test:db
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMemberResponseSchema,
  projectListResponseSchema,
  projectMemberListResponseSchema,
  projectSchema,
} from '@app/shared';
import { assertActorStillAdmin } from '../auth/actor.js';
import type { AuthContext } from '../auth/sessions.js';
import { createTestApp, createUser, type TestApp } from '../test-support/db-app.js';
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
let categoryId: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  viewer = await newUser(t, 'viewer');
  categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
});
afterAll(async () => {
  await t.close();
});

async function createProject(extra: Record<string, unknown> = {}) {
  const r = await api(t, 'POST', '/projects', admin.l, {
    name: uniqueName('案件'),
    categoryId,
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; name: string; version: number };
}

async function addMember(projectId: string, userId: string) {
  const r = await api(t, 'POST', `/projects/${projectId}/members`, admin.l, { userId });
  expect([200, 201], JSON.stringify(r.body)).toContain(r.status);
  return r;
}

const auditOf = (action: string, targetId: string) =>
  t.owner.auditLog.findMany({ where: { action, targetId } });

describe('#20 POST /projects', () => {
  it('作成できる：201・Project の形・版1・最終更新者・監査ログ。作成した管理者は自動ではメンバーにならない', async () => {
    const name = uniqueName('作成');
    const r = await api(t, 'POST', '/projects', admin.l, {
      name,
      categoryId,
      description: '説明\n2行目',
      startDate: '2026-04-01',
      endDate: '2026-09-30',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const p = projectSchema.parse(r.body);
    expect(p).toMatchObject({
      name,
      description: '説明\n2行目',
      startDate: '2026-04-01',
      endDate: '2026-09-30',
      isArchived: false,
      archivedAt: null,
      version: 1,
      lastUpdatedBy: { id: admin.user.id },
    });
    expect(p.category.id).toBe(categoryId);
    expect(p.createdAt).toMatch(/\+09:00$/);
    expect(await auditOf('project.create', p.id)).toHaveLength(1);
    expect(
      await t.owner.projectMember.count({ where: { projectId: p.id, userId: admin.user.id } }),
    ).toBe(0);
  });

  it('任意項目は省略できる（説明・日付は null）', async () => {
    const p = projectSchema.parse(await createProject());
    expect(p).toMatchObject({ description: null, startDate: null, endDate: null });
  });

  it('名前：100文字は可、101文字・空・空白だけは 400（境界値）', async () => {
    const ok = await api(t, 'POST', '/projects', admin.l, {
      name: `${'あ'.repeat(94)}${Math.random().toString(36).slice(2, 8)}`,
      categoryId,
    });
    expect(ok.status).toBe(201);
    const long = await api(t, 'POST', '/projects', admin.l, { name: 'あ'.repeat(101), categoryId });
    expectProblem(long, 400, 'VALIDATION_FAILED');
    expect(long.body.errors).toEqual([
      expect.objectContaining({ field: 'name', code: 'TOO_LONG' }),
    ]);
    for (const name of ['', '   ']) {
      const r = await api(t, 'POST', '/projects', admin.l, { name, categoryId });
      expectProblem(r, 400, 'VALIDATION_FAILED');
      expect(r.body.errors[0]).toMatchObject({ field: 'name', code: 'REQUIRED' });
    }
  });

  it('説明：2000文字は可、2001文字は 400。日付：終了 < 開始は DATE_ORDER（endDate）、同日は可', async () => {
    expect(
      (
        await api(t, 'POST', '/projects', admin.l, {
          name: uniqueName('説明'),
          categoryId,
          description: 'あ'.repeat(2000),
        })
      ).status,
    ).toBe(201);
    const long = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('説明'),
      categoryId,
      description: 'あ'.repeat(2001),
    });
    expectProblem(long, 400, 'VALIDATION_FAILED');
    expect(long.body.errors[0]).toMatchObject({ field: 'description', code: 'TOO_LONG' });

    const bad = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('日付'),
      categoryId,
      startDate: '2026-04-02',
      endDate: '2026-04-01',
    });
    expectProblem(bad, 400, 'VALIDATION_FAILED');
    expect(bad.body.errors).toEqual([
      expect.objectContaining({ field: 'endDate', code: 'DATE_ORDER' }),
    ]);
    expect(
      (
        await api(t, 'POST', '/projects', admin.l, {
          name: uniqueName('日付'),
          categoryId,
          startDate: '2026-04-01',
          endDate: '2026-04-01',
        })
      ).status,
    ).toBe(201);
  });

  it('日付の形式・範囲、未知の項目、必須の欠落は 400', async () => {
    const r = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('x'),
      categoryId,
      startDate: '2026-02-30',
      endDate: '2100-01-01',
      extra: 1,
    });
    expectProblem(r, 400, 'VALIDATION_FAILED');
    const codes = Object.fromEntries(
      (r.body.errors as { field: string; code: string }[]).map((e) => [e.field, e.code]),
    );
    expect(codes).toEqual({
      startDate: 'INVALID_FORMAT',
      endDate: 'OUT_OF_RANGE',
      extra: 'UNKNOWN_FIELD',
    });
    const missing = await api(t, 'POST', '/projects', admin.l, {});
    expectProblem(missing, 400, 'VALIDATION_FAILED');
    expect(missing.body.errors.map((e: { field: string }) => e.field).sort()).toEqual([
      'categoryId',
      'name',
    ]);
  });

  it('区分がない・削除済みは INVALID_REFERENCE（categoryId）', async () => {
    const none = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('x'),
      categoryId: '00000000-0000-4000-8000-000000000000',
    });
    expectProblem(none, 400, 'VALIDATION_FAILED');
    expect(none.body.errors[0]).toMatchObject({ field: 'categoryId', code: 'INVALID_REFERENCE' });

    const deleted = await t.owner.category.create({
      data: { name: uniqueName('削除済み区分'), sortOrder: 99, deletedAt: new Date() },
    });
    const r = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('x'),
      categoryId: deleted.id,
    });
    expect(r.body.errors[0]).toMatchObject({ field: 'categoryId', code: 'INVALID_REFERENCE' });
    const notUuid = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('x'),
      categoryId: 'abc',
    });
    expect(notUuid.body.errors[0]).toMatchObject({ field: 'categoryId', code: 'INVALID_FORMAT' });
  });

  it('名前の重複は 409 DUPLICATE_VALUE（アーカイブ済みを含む）。同時の作成は1件だけ成功する', async () => {
    const p = await createProject();
    const dup = await api(t, 'POST', '/projects', admin.l, { name: p.name, categoryId });
    expectProblem(dup, 409, 'DUPLICATE_VALUE');
    expect(dup.body.errors).toEqual([
      expect.objectContaining({ field: 'name', code: 'DUPLICATE' }),
    ]);

    expect(
      (await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, { version: 1 })).status,
    ).toBe(200);
    expectProblem(
      await api(t, 'POST', '/projects', admin.l, { name: p.name, categoryId }),
      409,
      'DUPLICATE_VALUE',
    );

    const name = uniqueName('同時');
    const rs = await Promise.all(
      Array.from({ length: 4 }, () => api(t, 'POST', '/projects', admin.l, { name, categoryId })),
    );
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409 && r.body.code === 'DUPLICATE_VALUE')).toHaveLength(3);
  });
});

describe('#19 GET /projects・#21 GET /projects/{id}', () => {
  it('管理者は全プロジェクトを名前順で見られ、既定ではアーカイブを除く。includeArchived=true で含む', async () => {
    const a = await createProject();
    const b = await createProject();
    await api(t, 'POST', `/projects/${b.id}/archive`, admin.l, { version: 1 });

    const r = await api(t, 'GET', '/projects', admin.l);
    expect(r.status).toBe(200);
    const list = projectListResponseSchema.parse(r.body);
    expect(typeof list.cursor).toBe('number');
    const ids = list.items.map((p) => p.id);
    expect(ids).toContain(a.id);
    expect(ids).not.toContain(b.id);
    expect(list.items.every((p) => !p.isArchived)).toBe(true);
    const names = list.items.map((p) => p.name);
    expect(names).toEqual([...names].sort((x, y) => new Intl.Collator('ja').compare(x, y)));

    const all = projectListResponseSchema.parse(
      (await api(t, 'GET', '/projects?includeArchived=true', admin.l)).body,
    );
    expect(all.items.map((p) => p.id)).toContain(b.id);
    expectProblem(
      await api(t, 'GET', '/projects?includeArchived=yes', admin.l),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(await api(t, 'GET', '/projects?foo=1', admin.l), 400, 'VALIDATION_FAILED');
  });

  it('担当者・閲覧者はメンバーのプロジェクトだけ。メンバーでない詳細は 404（存在を伏せる）', async () => {
    const mine = await createProject();
    const other = await createProject();
    await addMember(mine.id, member.user.id);
    await addMember(mine.id, viewer.user.id);

    for (const who of [member, viewer]) {
      const list = projectListResponseSchema.parse((await api(t, 'GET', '/projects', who.l)).body);
      expect(list.items.map((p) => p.id)).toEqual(expect.arrayContaining([mine.id]));
      expect(list.items.map((p) => p.id)).not.toContain(other.id);
      expect((await api(t, 'GET', `/projects/${mine.id}`, who.l)).status).toBe(200);
      expectProblem(await api(t, 'GET', `/projects/${other.id}`, who.l), 404, 'NOT_FOUND');
    }
    // 形式が UUID でないパスの ID は 404
    expectProblem(await api(t, 'GET', '/projects/not-a-uuid', admin.l), 404, 'NOT_FOUND');
    expectProblem(
      await api(t, 'GET', '/projects/00000000-0000-4000-8000-000000000000', admin.l),
      404,
      'NOT_FOUND',
    );
  });

  it('アーカイブ中でも、メンバーは読み取れる（読み取り専用）', async () => {
    const p = await createProject();
    await addMember(p.id, member.user.id);
    await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, { version: 1 });
    const r = await api(t, 'GET', `/projects/${p.id}`, member.l);
    expect(r.status).toBe(200);
    expect(r.body.isArchived).toBe(true);
    const list = projectListResponseSchema.parse(
      (await api(t, 'GET', '/projects?includeArchived=true', member.l)).body,
    );
    expect(list.items.map((x) => x.id)).toContain(p.id);
  });

  it('件数・進捗率：メンバー数・削除済みを除くタスク数・進捗率の単純平均（四捨五入）。タスクがなければ null', async () => {
    const p = await createProject();
    await addMember(p.id, member.user.id);
    const status = await t.owner.status.findFirstOrThrow({ where: { deletedAt: null } });
    const mk = (progress: number, deletedAt: Date | null = null) =>
      t.owner.task.create({
        data: {
          projectId: p.id,
          name: 'T',
          statusId: status.id,
          sortKey: 'a0',
          progress,
          createdById: admin.user.id,
          updatedById: admin.user.id,
          deletedAt,
          deletedById: deletedAt === null ? null : admin.user.id,
        },
      });
    const find = async () =>
      projectListResponseSchema
        .parse((await api(t, 'GET', '/projects', admin.l)).body)
        .items.find((x) => x.id === p.id);

    expect(await find()).toMatchObject({ memberCount: 1, taskCount: 0, progressPercent: null });
    await mk(0);
    await mk(50);
    await mk(51);
    await mk(100, new Date()); // 削除済みは数えない
    // (0+50+51)/3 = 33.67 → 34
    expect(await find()).toMatchObject({ taskCount: 3, progressPercent: 34 });
    await t.owner.task.deleteMany({ where: { projectId: p.id } });
  });
});

describe('#22 PATCH /projects/{id}', () => {
  it('名前・区分・説明・日付を変更でき、版が上がり、省略した項目は変わらない。null で未入力にできる', async () => {
    const p = await createProject({
      description: '元',
      startDate: '2026-04-01',
      endDate: '2026-09-30',
    });
    const name = uniqueName('変更後');
    const r = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {
      version: 1,
      name,
      description: null,
      endDate: '2026-12-31',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      name,
      description: null,
      startDate: '2026-04-01',
      endDate: '2026-12-31',
      version: 2,
    });
    // 別の区分へ
    const other = await t.owner.category.create({
      data: { name: uniqueName('区分'), sortOrder: 98 },
    });
    const r2 = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {
      version: 2,
      categoryId: other.id,
    });
    expect(r2.body.category.id).toBe(other.id);
    expect(r2.body.version).toBe(3);
  });

  it('値が何も変わらない要求は版を進めず現状を返す（版の照合はする）', async () => {
    const p = await createProject({ description: '同じ' });
    const same = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {
      version: 1,
      name: p.name,
      description: '同じ',
    });
    expect(same.status).toBe(200);
    expect(same.body.version).toBe(1);
    expectProblem(
      await api(t, 'PATCH', `/projects/${p.id}`, admin.l, { version: 9, name: p.name }),
      409,
      'VERSION_CONFLICT',
    );
  });

  it('版の不一致は 409 VERSION_CONFLICT（最終更新者・現在の内容つき）。同時の更新は片方だけ成功する', async () => {
    const p = await createProject();
    expect(
      (await api(t, 'PATCH', `/projects/${p.id}`, admin.l, { version: 1, description: 'A' }))
        .status,
    ).toBe(200);
    const r = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, { version: 1, description: 'B' });
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({
      resource: 'project',
      id: p.id,
      deleted: false,
      currentVersion: 2,
      lastUpdatedBy: { id: admin.user.id },
    });
    expect(r.body.conflict.current).toMatchObject({ description: 'A', version: 2 });
    expect(r.body.detail).toContain(admin.user.displayName);

    const q = await createProject();
    const rs = await Promise.all(
      ['X', 'Y', 'Z'].map((d) =>
        api(t, 'PATCH', `/projects/${q.id}`, admin.l, { version: 1, description: d }),
      ),
    );
    expect(rs.filter((x) => x.status === 200)).toHaveLength(1);
    expect(rs.filter((x) => x.status === 409 && x.body.code === 'VERSION_CONFLICT')).toHaveLength(
      2,
    );
  });

  it('片方だけ送った日付も保存済みの値と合わせて検査する（DATE_ORDER）。名前の重複は 409。区分の参照が無効なら 400', async () => {
    const p = await createProject({ startDate: '2026-04-10', endDate: '2026-04-20' });
    const bad = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {
      version: 1,
      endDate: '2026-04-09',
    });
    expectProblem(bad, 400, 'VALIDATION_FAILED');
    expect(bad.body.errors[0]).toMatchObject({ field: 'endDate', code: 'DATE_ORDER' });
    const bad2 = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {
      version: 1,
      startDate: '2026-04-21',
    });
    expect(bad2.body.errors[0]).toMatchObject({ field: 'endDate', code: 'DATE_ORDER' });

    const other = await createProject();
    const dup = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {
      version: 1,
      name: other.name,
    });
    expectProblem(dup, 409, 'DUPLICATE_VALUE');
    const badCat = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {
      version: 1,
      categoryId: '00000000-0000-4000-8000-000000000000',
    });
    expect(badCat.body.errors[0]).toMatchObject({ field: 'categoryId', code: 'INVALID_REFERENCE' });
    // name に null は不可
    const nul = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, { version: 1, name: null });
    expectProblem(nul, 400, 'VALIDATION_FAILED');
  });

  it('アーカイブ中は 409 PROJECT_ARCHIVED（入力・版の検査より前）。存在しないプロジェクトは 404', async () => {
    const p = await createProject();
    await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, { version: 1 });
    expectProblem(
      await api(t, 'PATCH', `/projects/${p.id}`, admin.l, { version: 99, name: 'x' }),
      409,
      'PROJECT_ARCHIVED',
    );
    expectProblem(await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {}), 409, 'PROJECT_ARCHIVED');
    expectProblem(
      await api(t, 'PATCH', '/projects/00000000-0000-4000-8000-000000000000', admin.l, {
        version: 1,
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('#23 archive・#24 restore', () => {
  it('アーカイブ → 復元。版が上がり、archivedAt が入って消え、監査ログが残る', async () => {
    const p = await createProject();
    const a = await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, { version: 1 });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body).toMatchObject({ isArchived: true, version: 2 });
    expect(a.body.archivedAt).toMatch(/\+09:00$/);
    expect(await auditOf('project.archive', p.id)).toHaveLength(1);

    const r = await api(t, 'POST', `/projects/${p.id}/restore`, admin.l, { version: 2 });
    expect(r.body).toMatchObject({ isArchived: false, archivedAt: null, version: 3 });
    expect(await auditOf('project.restore', p.id)).toHaveLength(1);
  });

  it('アーカイブ済みの再アーカイブは 409 PROJECT_ARCHIVED、版の違いは 409 VERSION_CONFLICT、復元済みの復元は変更なし', async () => {
    const p = await createProject();
    expectProblem(
      await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, { version: 7 }),
      409,
      'VERSION_CONFLICT',
    );
    await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, { version: 1 });
    expectProblem(
      await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, { version: 2 }),
      409,
      'PROJECT_ARCHIVED',
    );
    expectProblem(
      await api(t, 'POST', `/projects/${p.id}/restore`, admin.l, { version: 1 }),
      409,
      'VERSION_CONFLICT',
    );
    await api(t, 'POST', `/projects/${p.id}/restore`, admin.l, { version: 2 });
    const noop = await api(t, 'POST', `/projects/${p.id}/restore`, admin.l, { version: 3 });
    expect(noop.status).toBe(200);
    expect(noop.body.version).toBe(3);
    expectProblem(
      await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, {}),
      400,
      'VALIDATION_FAILED',
    );
  });
});

describe('#25 〜 #27 メンバー', () => {
  it('追加（201）→ もう一度（200・冪等・同じ日時）→ 一覧。管理者にだけ権限（role）が見える', async () => {
    const p = await createProject();
    const first = await api(t, 'POST', `/projects/${p.id}/members`, admin.l, {
      userId: member.user.id,
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const dto = addMemberResponseSchema.parse(first.body);
    expect(dto.user).toMatchObject({ id: member.user.id, isActive: true });
    const second = await api(t, 'POST', `/projects/${p.id}/members`, admin.l, {
      userId: member.user.id,
    });
    expect(second.status).toBe(200);
    expect(second.body.addedAt).toBe(dto.addedAt);
    expect(await auditOf('project.member.add', p.id)).toHaveLength(1); // 冪等：2回目は記録しない

    const asAdmin = projectMemberListResponseSchema.parse(
      (await api(t, 'GET', `/projects/${p.id}/members`, admin.l)).body,
    );
    expect(asAdmin.items).toHaveLength(1);
    expect(asAdmin.items[0]?.role).toBe('member');
    const asMember = await api(t, 'GET', `/projects/${p.id}/members`, member.l);
    expect(asMember.status).toBe(200);
    expect(asMember.body.items[0]).not.toHaveProperty('role');
    expectProblem(await api(t, 'GET', `/projects/${p.id}/members`, viewer.l), 404, 'NOT_FOUND');
  });

  it('無効・匿名化済み・存在しない利用者は 400（USER_INACTIVE／INVALID_REFERENCE）。形式が違えば INVALID_FORMAT', async () => {
    const p = await createProject();
    const inactive = await createUser(t, { isActive: false });
    const r = await api(t, 'POST', `/projects/${p.id}/members`, admin.l, { userId: inactive.id });
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(r.body.errors[0]).toMatchObject({ field: 'userId', code: 'USER_INACTIVE' });
    const anon = await createUser(t, { isActive: false });
    await t.owner.user.update({ where: { id: anon.id }, data: { anonymizedAt: new Date() } });
    expect(
      (await api(t, 'POST', `/projects/${p.id}/members`, admin.l, { userId: anon.id })).body
        .errors[0].code,
    ).toBe('USER_INACTIVE');
    const none = await api(t, 'POST', `/projects/${p.id}/members`, admin.l, {
      userId: '00000000-0000-4000-8000-000000000000',
    });
    expect(none.body.errors[0]).toMatchObject({ field: 'userId', code: 'INVALID_REFERENCE' });
    const bad = await api(t, 'POST', `/projects/${p.id}/members`, admin.l, { userId: 'x' });
    expect(bad.body.errors[0]).toMatchObject({ field: 'userId', code: 'INVALID_FORMAT' });
    expectProblem(
      await api(t, 'POST', `/projects/${p.id}/members`, admin.l, {}),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('除外（204）→ もう一度は 404。再追加は戻る（201）。除外してもタスクの担当者の値は変えない', async () => {
    const p = await createProject();
    await addMember(p.id, member.user.id);
    const status = await t.owner.status.findFirstOrThrow({ where: { deletedAt: null } });
    const task = await t.owner.task.create({
      data: {
        projectId: p.id,
        name: 'T',
        statusId: status.id,
        sortKey: 'a0',
        plannedAssigneeId: member.user.id,
        createdById: admin.user.id,
        updatedById: admin.user.id,
      },
    });

    const del = await api(t, 'DELETE', `/projects/${p.id}/members/${member.user.id}`, admin.l);
    expect(del.status).toBe(204);
    expect(await auditOf('project.member.remove', p.id)).toHaveLength(1);
    expectProblem(
      await api(t, 'DELETE', `/projects/${p.id}/members/${member.user.id}`, admin.l),
      404,
      'NOT_FOUND',
    );
    // 除外された担当者はプロジェクトを参照できなくなる
    expectProblem(await api(t, 'GET', `/projects/${p.id}`, member.l), 404, 'NOT_FOUND');
    const after = await t.owner.task.findUniqueOrThrow({ where: { id: task.id } });
    expect(after.plannedAssigneeId).toBe(member.user.id);
    expect(after.version).toBe(1);

    const again = await api(t, 'POST', `/projects/${p.id}/members`, admin.l, {
      userId: member.user.id,
    });
    expect(again.status).toBe(201);
    expect((await api(t, 'GET', `/projects/${p.id}`, member.l)).status).toBe(200);
    await t.owner.task.deleteMany({ where: { projectId: p.id } });
  });

  it('アーカイブ中は追加も除外も 409 PROJECT_ARCHIVED。存在しないプロジェクト・不正な ID は 404', async () => {
    const p = await createProject();
    await addMember(p.id, member.user.id);
    await api(t, 'POST', `/projects/${p.id}/archive`, admin.l, { version: 1 });
    expectProblem(
      await api(t, 'POST', `/projects/${p.id}/members`, admin.l, { userId: viewer.user.id }),
      409,
      'PROJECT_ARCHIVED',
    );
    expectProblem(
      await api(t, 'DELETE', `/projects/${p.id}/members/${member.user.id}`, admin.l),
      409,
      'PROJECT_ARCHIVED',
    );
    expectProblem(
      await api(t, 'POST', '/projects/00000000-0000-4000-8000-000000000000/members', admin.l, {
        userId: member.user.id,
      }),
      404,
      'NOT_FOUND',
    );
    expectProblem(
      await api(t, 'DELETE', `/projects/${p.id}/members/not-a-uuid`, admin.l),
      404,
      'NOT_FOUND',
    );
  });
});

describe('assertActorStillAdmin：書き込みの中で、実行者がまだ有効な管理者かを読み直す（RV1-007）', () => {
  // ガードの判定の後に降格・無効化・匿名化が確定した状況は、ガードとトランザクションの間に割り込めないため、
  // 読み直しの関数そのものを、状態ごとに確かめる（各ルートは書き込みの最初にこれを呼ぶ）。
  const ctxOf = (id: string) => ({ user: { id } }) as unknown as AuthContext;

  it('有効な管理者は通る。降格・無効化・匿名化された実行者は 403 FORBIDDEN', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    await expect(assertActorStillAdmin(t.owner, ctxOf(u.id))).resolves.toBeUndefined();
    await t.owner.user.update({ where: { id: u.id }, data: { isActive: false } });
    await expect(assertActorStillAdmin(t.owner, ctxOf(u.id))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await t.owner.user.update({ where: { id: u.id }, data: { isActive: true, role: 'member' } });
    await expect(assertActorStillAdmin(t.owner, ctxOf(u.id))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await t.owner.user.update({
      where: { id: u.id },
      data: { role: 'admin', anonymizedAt: new Date() },
    });
    await expect(assertActorStillAdmin(t.owner, ctxOf(u.id))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      assertActorStillAdmin(t.owner, ctxOf('00000000-0000-4000-8000-000000000000')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('降格された管理者の既存のセッションは、次の要求から 403（ガード）', async () => {
    const other = await newAdmin(t);
    await t.owner.user.update({ where: { id: other.user.id }, data: { role: 'member' } });
    expectProblem(
      await api(t, 'POST', '/projects', other.l, { name: uniqueName('x'), categoryId }),
      403,
      'FORBIDDEN',
    );
  });
});

describe('SEC-074：#22 の監査 project.update', () => {
  it('変更した項目だけを前後の値つきで残す。説明は長さと SHA-256 だけで本文を残さない。変更なしは残さない', async () => {
    const p = await createProject({ description: '元の説明', startDate: '2026-04-01' });
    const name = uniqueName('監査後');
    const r = await api(t, 'PATCH', `/projects/${p.id}`, admin.l, {
      version: 1,
      name,
      description: '新しい説明文',
      endDate: '2026-12-31',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows = await t.owner.auditLog.findMany({
      where: { action: 'project.update', targetId: p.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorUserId: admin.user.id, targetType: 'project' });
    const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
    expect(rows[0]?.detail).toEqual({
      name: { from: p.name, to: name },
      description: {
        from: { length: 4, sha256: sha('元の説明') },
        to: { length: 6, sha256: sha('新しい説明文') },
      },
      endDate: { from: null, to: '2026-12-31' },
    });
    expect(JSON.stringify(rows[0]?.detail)).not.toContain('新しい説明文');

    // 説明を未入力にする：to は null。変更のない要求・失敗した要求は監査に残らない
    await api(t, 'PATCH', `/projects/${p.id}`, admin.l, { version: 2, description: null });
    await api(t, 'PATCH', `/projects/${p.id}`, admin.l, { version: 3, name });
    await api(t, 'PATCH', `/projects/${p.id}`, admin.l, { version: 99, name: 'x' });
    const after = await t.owner.auditLog.findMany({
      where: { action: 'project.update', targetId: p.id },
      orderBy: { id: 'asc' },
    });
    expect(after).toHaveLength(2);
    expect(after[1]?.detail).toEqual({
      description: { from: { length: 6, sha256: sha('新しい説明文') }, to: null },
    });
  });
});
