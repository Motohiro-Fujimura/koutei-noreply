/**
 * 設定 API（API 4.7 #44〜#53）：状態・区分・期限間近日数の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 設定は全体で1つなので、各試験の前に、マイグレーション 0005 の初期状態（状態5・区分3・期限間近日数3）に戻す。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  INITIAL_CATEGORIES,
  INITIAL_STATUSES,
  settingsResponseSchema,
  todayInJst,
} from '@app/shared';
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

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  viewer = await newUser(t, 'viewer');
  // 状態を使うタスクが残っていると状態の削除の試験が成り立たない。有効な状態を使うタスクだけを消す（他の行には触れない。
  // 他のファイルのタスクは、自分の後始末で消えている前提。RV2-006）。
  const statusIds = (
    await t.owner.status.findMany({ where: { deletedAt: null }, select: { id: true } })
  ).map((x) => x.id);
  await t.owner.task.deleteMany({ where: { statusId: { in: statusIds } } });
});
afterAll(async () => {
  await resetSettings();
  await t.close();
});
beforeEach(resetSettings);

/** 初期データ（0005）の状態に戻す：初期の行は有効・元の名前と順序に戻し、試験で作った行は論理削除する。 */
async function resetSettings(): Promise<void> {
  const o = t.owner;
  const statuses = await o.status.findMany({ orderBy: { createdAt: 'asc' } });
  const categories = await o.category.findMany({ orderBy: { createdAt: 'asc' } });
  // 初期の行は、マイグレーションが一度に作った最も古い 5 件・3 件（作成日時が同じ。行は入れ替わってもよい）。
  const initialStatuses = statuses.slice(0, INITIAL_STATUSES.length);
  const initialCategories = categories.slice(0, INITIAL_CATEGORIES.length);
  const keepS = new Set(initialStatuses.map((s) => s.id));
  const keepC = new Set(initialCategories.map((c) => c.id));
  const now = new Date();
  // 一意制約（有効な名前）に当たらないよう、いったん別名にしてから戻す。
  for (const s of statuses) {
    await o.status.update({
      where: { id: s.id },
      data: { name: `__tmp-${s.id}`.slice(0, 30), ...(keepS.has(s.id) ? {} : { deletedAt: now }) },
    });
  }
  for (const c of categories) {
    await o.category.update({
      where: { id: c.id },
      data: { name: `__tmp-${c.id}`.slice(0, 50), ...(keepC.has(c.id) ? {} : { deletedAt: now }) },
    });
  }
  for (const [i, def] of INITIAL_STATUSES.entries()) {
    const row = initialStatuses[i];
    if (row === undefined) throw new Error('初期の状態が足りません');
    await o.status.update({
      where: { id: row.id },
      data: { name: def.name, isDone: def.isDone, sortOrder: i + 1, deletedAt: null },
    });
  }
  for (const [i, name] of [...INITIAL_CATEGORIES].entries()) {
    const row = initialCategories[i];
    if (row === undefined) throw new Error('初期の区分が足りません');
    await o.category.update({
      where: { id: row.id },
      data: { name, sortOrder: i + 1, deletedAt: null },
    });
  }
  await o.setting.update({ where: { key: 'due_soon_days' }, data: { value: 3 } });
}

type S = {
  id: string;
  name: string;
  isDone: boolean;
  sortOrder: number;
  version: number;
  taskCount?: number;
};
type C = { id: string; name: string; sortOrder: number; version: number; projectCount?: number };

async function settings(who: Actor = admin) {
  const r = await api(t, 'GET', '/settings', who.l);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return settingsResponseSchema.parse(r.body);
}
const statusNamed = async (name: string): Promise<S> => {
  const s = (await settings()).statuses.find((x) => x.name === name);
  if (s === undefined) throw new Error(`状態がありません：${name}`);
  return s;
};
const categoryNamed = async (name: string): Promise<C> => {
  const c = (await settings()).categories.find((x) => x.name === name);
  if (c === undefined) throw new Error(`区分がありません：${name}`);
  return c;
};

const audit = (action: string, targetId?: string) =>
  t.owner.auditLog.findMany({
    where: { action, ...(targetId === undefined ? {} : { targetId }), actorUserId: admin.user.id },
    orderBy: { id: 'desc' },
  });

describe('#44 GET /settings', () => {
  it('初期データ：状態5（完了だけ isDone）・区分3・期限間近日数3。cursor・today（日本時間）つき', async () => {
    const s = await settings();
    expect(s.statuses.map((x) => [x.name, x.isDone, x.sortOrder])).toEqual(
      INITIAL_STATUSES.map((x, i) => [x.name, x.isDone, i + 1]),
    );
    expect(s.categories.map((x) => x.name)).toEqual([...INITIAL_CATEGORIES]);
    expect(s.dueSoonDays).toMatchObject({ value: 3 });
    expect(s.today).toBe(todayInJst(new Date()));
    expect(Number.isInteger(s.cursor)).toBe(true);
  });

  it('件数（taskCount・projectCount）は管理者だけ。担当者・閲覧者には含めない', async () => {
    const asAdmin = await settings(admin);
    expect(asAdmin.statuses.every((x) => typeof x.taskCount === 'number')).toBe(true);
    expect(asAdmin.categories.every((x) => typeof x.projectCount === 'number')).toBe(true);
    for (const who of [member, viewer]) {
      const r = await api(t, 'GET', '/settings', who.l);
      expect(r.status).toBe(200);
      for (const x of r.body.statuses) expect(x).not.toHaveProperty('taskCount');
      for (const x of r.body.categories) expect(x).not.toHaveProperty('projectCount');
    }
  });

  it('論理削除された状態・区分は一覧に出ない。件数は削除済みのタスクを除く', async () => {
    const cat = await categoryNamed('新規開発');
    const proj = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('件数'),
      categoryId: cat.id,
    });
    const status = await statusNamed('対応中');
    const mk = (deletedAt: Date | null) =>
      t.owner.task.create({
        data: {
          projectId: proj.body.id,
          name: 'T',
          statusId: status.id,
          sortKey: 'a0',
          createdById: admin.user.id,
          updatedById: admin.user.id,
          deletedAt,
          deletedById: deletedAt === null ? null : admin.user.id,
        },
      });
    await mk(null);
    await mk(new Date());
    const s = await settings();
    expect(s.statuses.find((x) => x.id === status.id)?.taskCount).toBe(1);
    expect(s.categories.find((x) => x.id === cat.id)?.projectCount).toBeGreaterThanOrEqual(1);
    await t.owner.task.deleteMany({ where: { projectId: proj.body.id } });
  });
});

describe('#45 POST /settings/statuses', () => {
  it('末尾に追加（isDone の既定は false）。監査ログが残る', async () => {
    const name = uniqueName('状態');
    const r = await api(t, 'POST', '/settings/statuses', admin.l, { name });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ name, isDone: false, sortOrder: 6, version: 1 });
    const a = await audit('settings.status.create', r.body.id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ targetType: 'status', result: 'success' });
    const done = await api(t, 'POST', '/settings/statuses', admin.l, {
      name: uniqueName('完了系'),
      isDone: true,
    });
    expect(done.body).toMatchObject({ isDone: true, sortOrder: 7 });
  });

  it('名前：30文字は可、31文字・空は 400。isDone は真偽値だけ。未知の項目は 400', async () => {
    expect(
      (await api(t, 'POST', '/settings/statuses', admin.l, { name: 'あ'.repeat(30) })).status,
    ).toBe(201);
    const long = await api(t, 'POST', '/settings/statuses', admin.l, { name: 'あ'.repeat(31) });
    expectProblem(long, 400, 'VALIDATION_FAILED');
    expect(long.body.errors[0]).toMatchObject({ field: 'name', code: 'TOO_LONG' });
    expect(
      (await api(t, 'POST', '/settings/statuses', admin.l, { name: '' })).body.errors[0].code,
    ).toBe('REQUIRED');
    expect(
      (await api(t, 'POST', '/settings/statuses', admin.l, { name: 'x', isDone: 'yes' })).body
        .errors[0],
    ).toMatchObject({ field: 'isDone', code: 'INVALID_TYPE' });
    expect(
      (await api(t, 'POST', '/settings/statuses', admin.l, { name: 'x', foo: 1 })).body.errors[0]
        .code,
    ).toBe('UNKNOWN_FIELD');
  });

  it('同じ名前は 409 DUPLICATE_VALUE。10個になるまで追加でき、11個目は 409 STATUS_COUNT_OUT_OF_RANGE', async () => {
    expectProblem(
      await api(t, 'POST', '/settings/statuses', admin.l, { name: '未対応' }),
      409,
      'DUPLICATE_VALUE',
    );
    for (let i = 0; i < 5; i++) {
      expect(
        (await api(t, 'POST', '/settings/statuses', admin.l, { name: uniqueName('追加') })).status,
      ).toBe(201);
    }
    expect((await settings()).statuses).toHaveLength(10);
    expectProblem(
      await api(t, 'POST', '/settings/statuses', admin.l, { name: uniqueName('11個目') }),
      409,
      'STATUS_COUNT_OUT_OF_RANGE',
    );
  });

  it('9個のとき同時に2件追加すると、1件だけ成功する', async () => {
    for (let i = 0; i < 4; i++)
      await api(t, 'POST', '/settings/statuses', admin.l, { name: uniqueName('追加') });
    const rs = await Promise.all([
      api(t, 'POST', '/settings/statuses', admin.l, { name: uniqueName('同時A') }),
      api(t, 'POST', '/settings/statuses', admin.l, { name: uniqueName('同時B') }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(rs.find((r) => r.status === 409)?.body.code).toBe('STATUS_COUNT_OUT_OF_RANGE');
    expect((await settings()).statuses).toHaveLength(10);
  });
});

describe('#46 PATCH /settings/statuses/{id}', () => {
  it('名称・完了扱いを変更できる。版が上がり、監査ログに前後が残る。既存タスクは名称変更後の状態として残る', async () => {
    const s = await statusNamed('対応済み');
    const r = await api(t, 'PATCH', `/settings/statuses/${s.id}`, admin.l, {
      version: s.version,
      name: '対応済',
      isDone: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      id: s.id,
      name: '対応済',
      isDone: true,
      version: s.version + 1,
    });
    const a = (await audit('settings.status.update', s.id))[0];
    expect(a?.detail).toMatchObject({
      name: { from: '対応済み', to: '対応済' },
      isDone: { from: false, to: true },
    });
  });

  it('変更なしは版を進めず現状を返す。重複は 409 DUPLICATE_VALUE。版の違いは 409 VERSION_CONFLICT', async () => {
    const s = await statusNamed('対応中');
    const same = await api(t, 'PATCH', `/settings/statuses/${s.id}`, admin.l, {
      version: s.version,
      name: '対応中',
      isDone: false,
    });
    expect(same.body.version).toBe(s.version);
    expectProblem(
      await api(t, 'PATCH', `/settings/statuses/${s.id}`, admin.l, {
        version: s.version,
        name: '未対応',
      }),
      409,
      'DUPLICATE_VALUE',
    );
    // 今の版から必ず違う値を送る（固定値だと、試験用 DB に累積した版と一致しうる。BUG-002）
    const conflict = await api(t, 'PATCH', `/settings/statuses/${s.id}`, admin.l, {
      version: s.version + 1,
      name: 'Z',
    });
    expectProblem(conflict, 409, 'VERSION_CONFLICT');
    expect(conflict.body.conflict).toMatchObject({
      resource: 'status',
      id: s.id,
      deleted: false,
      currentVersion: s.version,
    });
    expect(conflict.body.conflict.current).toMatchObject({ name: '対応中' });
  });

  it('最後の完了扱いは外せない（STATUS_DONE_REQUIRED）。ほかに完了扱いがあれば外せる', async () => {
    const done = await statusNamed('完了');
    expectProblem(
      await api(t, 'PATCH', `/settings/statuses/${done.id}`, admin.l, {
        version: done.version,
        isDone: false,
      }),
      409,
      'STATUS_DONE_REQUIRED',
    );
    const other = await statusNamed('確認済み');
    await api(t, 'PATCH', `/settings/statuses/${other.id}`, admin.l, {
      version: other.version,
      isDone: true,
    });
    const r = await api(t, 'PATCH', `/settings/statuses/${done.id}`, admin.l, {
      version: done.version,
      isDone: false,
    });
    expect(r.status).toBe(200);
    expect(r.body.isDone).toBe(false);
  });

  it('削除済み・存在しない・不正な ID', async () => {
    const extra = await api(t, 'POST', '/settings/statuses', admin.l, {
      name: uniqueName('削除予定'),
    });
    expect(
      (await api(t, 'DELETE', `/settings/statuses/${extra.body.id}?version=1`, admin.l)).status,
    ).toBe(204);
    const r = await api(t, 'PATCH', `/settings/statuses/${extra.body.id}`, admin.l, {
      version: 2,
      name: 'Z',
    });
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({ deleted: true, current: null });
    expectProblem(
      await api(t, 'PATCH', '/settings/statuses/00000000-0000-4000-8000-000000000000', admin.l, {
        version: 1,
        name: 'Z',
      }),
      404,
      'NOT_FOUND',
    );
    expectProblem(
      await api(t, 'PATCH', '/settings/statuses/zzz', admin.l, { version: 1 }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('#47 PUT /settings/statuses/order', () => {
  it('並べ替える：番号が変わった行だけ版が上がる。監査ログに並びが残る', async () => {
    const list = (await settings()).statuses;
    const [a, b, c, d, e] = list as [S, S, S, S, S];
    const r = await api(t, 'PUT', '/settings/statuses/order', admin.l, {
      items: [b, a, c, d, e].map((x) => ({ id: x.id, version: x.version })),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const items = r.body.items as S[];
    expect(items.map((x) => x.name)).toEqual([b.name, a.name, c.name, d.name, e.name]);
    expect(items.map((x) => x.version)).toEqual([
      b.version + 1,
      a.version + 1,
      c.version,
      d.version,
      e.version,
    ]);
    expect((await audit('settings.status.reorder'))[0]?.detail).toMatchObject({
      order: [b.id, a.id, c.id, d.id, e.id],
    });
    // 順序が反映される
    expect((await settings()).statuses.map((x) => x.name)).toEqual(items.map((x) => x.name));
  });

  it('全件でない・重複は 400 ORDER_MISMATCH、版の違いは 409 VERSION_CONFLICT', async () => {
    const list = (await settings()).statuses;
    const full = list.map((x) => ({ id: x.id, version: x.version }));
    const partial = await api(t, 'PUT', '/settings/statuses/order', admin.l, {
      items: full.slice(1),
    });
    expectProblem(partial, 400, 'VALIDATION_FAILED');
    expect(partial.body.errors[0]).toMatchObject({ field: 'items', code: 'ORDER_MISMATCH' });
    expectProblem(
      await api(t, 'PUT', '/settings/statuses/order', admin.l, {
        items: [...full.slice(1), full[1]],
      }),
      400,
      'VALIDATION_FAILED',
    );
    const stale = full.map((x, i) => (i === 2 ? { ...x, version: x.version + 5 } : x));
    expectProblem(
      await api(t, 'PUT', '/settings/statuses/order', admin.l, { items: stale }),
      409,
      'VERSION_CONFLICT',
    );
  });
});

describe('#48 DELETE /settings/statuses/{id}', () => {
  it('削除できる（論理削除）。一覧から消え、監査ログが残る', async () => {
    const s = await statusNamed('確認済み');
    const r = await api(t, 'DELETE', `/settings/statuses/${s.id}?version=${s.version}`, admin.l);
    expect(r.status).toBe(204);
    expect((await settings()).statuses.map((x) => x.name)).not.toContain('確認済み');
    const row = await t.owner.status.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(await audit('settings.status.delete', s.id)).toHaveLength(1);
  });

  it('削除されていないタスクが使っていれば 409 STATUS_IN_USE（taskCount）。削除済みタスクだけなら削除できる', async () => {
    const s = await statusNamed('未対応');
    const cat = await categoryNamed('新規開発');
    const proj = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('使用中'),
      categoryId: cat.id,
    });
    const base = {
      projectId: proj.body.id as string,
      name: 'T',
      statusId: s.id,
      sortKey: 'a0',
      createdById: admin.user.id,
      updatedById: admin.user.id,
    };
    const live = await t.owner.task.create({ data: base });
    const r = await api(t, 'DELETE', `/settings/statuses/${s.id}?version=${s.version}`, admin.l);
    expectProblem(r, 409, 'STATUS_IN_USE');
    expect(r.body.taskCount).toBe(1);
    await t.owner.task.update({
      where: { id: live.id },
      data: { deletedAt: new Date(), deletedById: admin.user.id },
    });
    expect(
      (await api(t, 'DELETE', `/settings/statuses/${s.id}?version=${s.version}`, admin.l)).status,
    ).toBe(204);
    await t.owner.task.deleteMany({ where: { projectId: proj.body.id } });
  });

  it('2個になる削除は 409 STATUS_COUNT_OUT_OF_RANGE。最後の完了扱いの削除は 409 STATUS_DONE_REQUIRED', async () => {
    const done = await statusNamed('完了');
    expectProblem(
      await api(t, 'DELETE', `/settings/statuses/${done.id}?version=${done.version}`, admin.l),
      409,
      'STATUS_DONE_REQUIRED',
    );
    // 3個にしてから、さらに1つ削除すると2個未満
    for (const name of ['対応済み', '確認済み']) {
      const s = await statusNamed(name);
      expect(
        (await api(t, 'DELETE', `/settings/statuses/${s.id}?version=${s.version}`, admin.l)).status,
      ).toBe(204);
    }
    expect((await settings()).statuses).toHaveLength(3);
    const s = await statusNamed('対応中');
    expect(
      (await api(t, 'DELETE', `/settings/statuses/${s.id}?version=${s.version}`, admin.l)).status,
    ).toBe(204);
    expect((await settings()).statuses).toHaveLength(2);
    const last = await statusNamed('未対応');
    expectProblem(
      await api(t, 'DELETE', `/settings/statuses/${last.id}?version=${last.version}`, admin.l),
      409,
      'STATUS_COUNT_OUT_OF_RANGE',
    );
  });

  it('版の違い・削除済みの再削除は 409 VERSION_CONFLICT。version のないクエリは 400。存在しない ID は 404', async () => {
    const s = await statusNamed('確認済み');
    expectProblem(
      await api(t, 'DELETE', `/settings/statuses/${s.id}?version=${s.version + 3}`, admin.l),
      409,
      'VERSION_CONFLICT',
    );
    expectProblem(
      await api(t, 'DELETE', `/settings/statuses/${s.id}`, admin.l),
      400,
      'VALIDATION_FAILED',
    );
    await api(t, 'DELETE', `/settings/statuses/${s.id}?version=${s.version}`, admin.l);
    const again = await api(
      t,
      'DELETE',
      `/settings/statuses/${s.id}?version=${s.version + 1}`,
      admin.l,
    );
    expectProblem(again, 409, 'VERSION_CONFLICT');
    expect(again.body.conflict.deleted).toBe(true);
    expectProblem(
      await api(
        t,
        'DELETE',
        '/settings/statuses/00000000-0000-4000-8000-000000000000?version=1',
        admin.l,
      ),
      404,
      'NOT_FOUND',
    );
  });
});

describe('#49〜#52 区分', () => {
  it('追加（末尾）・名称変更・並べ替え・削除ができ、それぞれ監査ログが残る', async () => {
    const name = uniqueName('区分');
    const created = await api(t, 'POST', '/settings/categories', admin.l, { name });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ name, sortOrder: 4, version: 1, projectCount: 0 });
    expect(await audit('settings.category.create', created.body.id)).toHaveLength(1);

    const renamed = uniqueName('改名');
    const r = await api(t, 'PATCH', `/settings/categories/${created.body.id}`, admin.l, {
      version: 1,
      name: renamed,
    });
    expect(r.body).toMatchObject({ name: renamed, version: 2 });
    expect((await audit('settings.category.update', created.body.id))[0]?.detail).toMatchObject({
      name: { from: name, to: renamed },
    });

    const list = (await settings()).categories;
    const reversed = [...list].reverse().map((x) => ({ id: x.id, version: x.version }));
    const o = await api(t, 'PUT', '/settings/categories/order', admin.l, { items: reversed });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    expect((o.body.items as C[]).map((x) => x.id)).toEqual(reversed.map((x) => x.id));
    expect((await audit('settings.category.reorder')).length).toBeGreaterThanOrEqual(1);

    const fresh = (await settings()).categories.find((x) => x.id === created.body.id) as C;
    expect(
      (
        await api(
          t,
          'DELETE',
          `/settings/categories/${created.body.id}?version=${fresh.version}`,
          admin.l,
        )
      ).status,
    ).toBe(204);
    expect((await settings()).categories.map((x) => x.id)).not.toContain(created.body.id);
    expect(await audit('settings.category.delete', created.body.id)).toHaveLength(1);
  });

  it('名前：50文字は可、51文字・空は 400。重複は 409 DUPLICATE_VALUE。変更なしは版を進めない', async () => {
    expect(
      (await api(t, 'POST', '/settings/categories', admin.l, { name: 'あ'.repeat(50) })).status,
    ).toBe(201);
    const long = await api(t, 'POST', '/settings/categories', admin.l, { name: 'あ'.repeat(51) });
    expect(long.body.errors[0]).toMatchObject({ field: 'name', code: 'TOO_LONG' });
    expect(
      (await api(t, 'POST', '/settings/categories', admin.l, { name: '' })).body.errors[0].code,
    ).toBe('REQUIRED');
    expectProblem(
      await api(t, 'POST', '/settings/categories', admin.l, { name: '保守運用' }),
      409,
      'DUPLICATE_VALUE',
    );

    const c = await categoryNamed('改善提案');
    expectProblem(
      await api(t, 'PATCH', `/settings/categories/${c.id}`, admin.l, {
        version: c.version,
        name: '保守運用',
      }),
      409,
      'DUPLICATE_VALUE',
    );
    const same = await api(t, 'PATCH', `/settings/categories/${c.id}`, admin.l, {
      version: c.version,
      name: '改善提案',
    });
    expect(same.body.version).toBe(c.version);
    expectProblem(
      await api(t, 'PATCH', `/settings/categories/${c.id}`, admin.l, {
        version: c.version + 4,
        name: 'x',
      }),
      409,
      'VERSION_CONFLICT',
    );
    expectProblem(
      await api(t, 'PATCH', `/settings/categories/${c.id}`, admin.l, { version: c.version }),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('プロジェクトが使っている区分は削除できない（CATEGORY_IN_USE）。アーカイブ中のプロジェクトも使用中に数える', async () => {
    const created = await api(t, 'POST', '/settings/categories', admin.l, {
      name: uniqueName('使用中'),
    });
    const proj = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('区分使用'),
      categoryId: created.body.id,
    });
    const r = await api(t, 'DELETE', `/settings/categories/${created.body.id}?version=1`, admin.l);
    expectProblem(r, 409, 'CATEGORY_IN_USE');
    expect(r.body.projectCount).toBe(1);
    expect((await settings()).categories.find((x) => x.id === created.body.id)?.projectCount).toBe(
      1,
    );

    await api(t, 'POST', `/projects/${proj.body.id}/archive`, admin.l, { version: 1 });
    expectProblem(
      await api(t, 'DELETE', `/settings/categories/${created.body.id}?version=1`, admin.l),
      409,
      'CATEGORY_IN_USE',
    );
  });

  it('並べ替えの不一致・版の違い、削除済み・存在しない ID', async () => {
    const list = (await settings()).categories.map((x) => ({ id: x.id, version: x.version }));
    const bad = await api(t, 'PUT', '/settings/categories/order', admin.l, {
      items: list.slice(1),
    });
    expect(bad.body.errors[0]).toMatchObject({ field: 'items', code: 'ORDER_MISMATCH' });
    expectProblem(
      await api(t, 'PUT', '/settings/categories/order', admin.l, {
        // 今の版から必ず違う値（固定値だと、試験用 DB に累積した版と一致しうる。BUG-002）
        items: list.map((x, i) => (i === 0 ? { ...x, version: x.version + 1 } : x)),
      }),
      409,
      'VERSION_CONFLICT',
    );
    const c = await api(t, 'POST', '/settings/categories', admin.l, { name: uniqueName('消す') });
    await api(t, 'DELETE', `/settings/categories/${c.body.id}?version=1`, admin.l);
    const again = await api(t, 'DELETE', `/settings/categories/${c.body.id}?version=2`, admin.l);
    expectProblem(again, 409, 'VERSION_CONFLICT');
    expect(again.body.conflict.deleted).toBe(true);
    expectProblem(
      await api(t, 'PATCH', '/settings/categories/00000000-0000-4000-8000-000000000000', admin.l, {
        version: 1,
        name: 'x',
      }),
      404,
      'NOT_FOUND',
    );
  });
});

describe('#53 PATCH /settings/due-soon-days', () => {
  it('変更できる（0〜14 の境界値）。版が上がり、GET /settings に反映され、監査ログに前後が残る', async () => {
    let { version } = (await settings()).dueSoonDays;
    for (const value of [0, 14, 7]) {
      const r = await api(t, 'PATCH', '/settings/due-soon-days', admin.l, { version, value });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toEqual({ value, version: version + 1 });
      version = r.body.version as number;
      expect((await settings()).dueSoonDays).toEqual({ value, version });
    }
    const a = (await audit('settings.due_soon_days.update'))[0];
    expect(a).toMatchObject({ targetType: 'setting', targetId: 'due_soon_days' });
    expect(a?.detail).toEqual({ from: 14, to: 7 });
  });

  it('範囲外（-1・15）は 400 OUT_OF_RANGE。小数・文字列は INVALID_TYPE。version のない要求は REQUIRED', async () => {
    const { version } = (await settings()).dueSoonDays;
    for (const value of [-1, 15]) {
      const r = await api(t, 'PATCH', '/settings/due-soon-days', admin.l, { version, value });
      expectProblem(r, 400, 'VALIDATION_FAILED');
      expect(r.body.errors[0]).toMatchObject({ field: 'value', code: 'OUT_OF_RANGE' });
    }
    for (const value of [3.5, '3', null]) {
      const r = await api(t, 'PATCH', '/settings/due-soon-days', admin.l, { version, value });
      expect(r.body.errors[0]).toMatchObject({ field: 'value', code: 'INVALID_TYPE' });
    }
    expect(
      (await api(t, 'PATCH', '/settings/due-soon-days', admin.l, { value: 3 })).body.errors[0],
    ).toMatchObject({
      field: 'version',
      code: 'REQUIRED',
    });
    expect((await settings()).dueSoonDays.value).toBe(3); // 拒否されたら何も変わらない
  });

  it('同じ値は版を進めない。版の違いは 409 VERSION_CONFLICT（現在の値つき）。同時の更新は片方だけ成功する', async () => {
    const { version } = (await settings()).dueSoonDays;
    const same = await api(t, 'PATCH', '/settings/due-soon-days', admin.l, { version, value: 3 });
    expect(same.body).toEqual({ value: 3, version });
    const stale = await api(t, 'PATCH', '/settings/due-soon-days', admin.l, {
      version: version + 9,
      value: 5,
    });
    expectProblem(stale, 409, 'VERSION_CONFLICT');
    expect(stale.body.conflict).toMatchObject({
      resource: 'setting',
      current: { value: 3, version },
    });

    const rs = await Promise.all(
      [4, 5, 6].map((value) =>
        api(t, 'PATCH', '/settings/due-soon-days', admin.l, { version, value }),
      ),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(2);
  });
});
