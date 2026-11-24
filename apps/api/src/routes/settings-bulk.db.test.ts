/**
 * 設定の一括保存 API（#65 PUT /settings/statuses・#66 PUT /settings/categories。RV2-002）の結合試験。
 * 設定は全体で1つなので、各試験の前に初期状態（状態5・区分3）へ戻す（settings.db.test.ts と同じ。ファイルは直列に実行する）。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { INITIAL_CATEGORIES, INITIAL_STATUSES, settingsResponseSchema } from '@app/shared';
import { createTestApp, type TestApp } from '../test-support/db-app.js';
import { api, expectProblem, newAdmin, uniqueName, type Actor } from '../test-support/api.js';

let t: TestApp;
let admin: Actor;
const createdProjects: string[] = [];

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
});
afterAll(async () => {
  await cleanup();
  await resetSettings();
  await t.close();
});
beforeEach(async () => {
  await cleanup();
  await resetSettings();
});

/** この試験が作ったタスク・プロジェクトだけを消す（他のファイルの行に触れない）。 */
async function cleanup(): Promise<void> {
  if (createdProjects.length === 0) return;
  await t.owner.task.deleteMany({ where: { projectId: { in: createdProjects } } });
}

/** 初期データ（0005）の状態に戻す。初期の行は元の名前・順序で有効に、試験で作った行は論理削除する。 */
async function resetSettings(): Promise<void> {
  const o = t.owner;
  const statuses = await o.status.findMany({ orderBy: { createdAt: 'asc' } });
  const categories = await o.category.findMany({ orderBy: { createdAt: 'asc' } });
  const initialS = statuses.slice(0, INITIAL_STATUSES.length);
  const initialC = categories.slice(0, INITIAL_CATEGORIES.length);
  const keepS = new Set(initialS.map((s) => s.id));
  const keepC = new Set(initialC.map((c) => c.id));
  const now = new Date();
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
    await o.status.update({
      where: { id: initialS[i]?.id as string },
      data: { name: def.name, isDone: def.isDone, sortOrder: i + 1, deletedAt: null },
    });
  }
  for (const [i, name] of [...INITIAL_CATEGORIES].entries()) {
    await o.category.update({
      where: { id: initialC[i]?.id as string },
      data: { name, sortOrder: i + 1, deletedAt: null },
    });
  }
}

async function settings() {
  const r = await api(t, 'GET', '/settings', admin.l);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return settingsResponseSchema.parse(r.body);
}

type S = { id: string; version: number; name: string; isDone: boolean };
const sRow = (s: S) => ({ id: s.id, version: s.version, name: s.name, isDone: s.isDone });
type C = { id: string; version: number; name: string };
const cRow = (c: C) => ({ id: c.id, version: c.version, name: c.name });

const putStatuses = (baseCursor: number, items: unknown[]) =>
  api(t, 'PUT', '/settings/statuses', admin.l, { baseCursor, items });
const putCategories = (baseCursor: number, items: unknown[]) =>
  api(t, 'PUT', '/settings/categories', admin.l, { baseCursor, items });

const auditCount = (action: string) =>
  t.owner.auditLog.count({ where: { action, actorUserId: admin.user.id } });

/** 状態を使うタスクを1件作る（試験の最後に cleanup が消す）。 */
async function taskUsing(statusId: string): Promise<void> {
  const cat = (await settings()).categories[0]?.id as string;
  const proj = await api(t, 'POST', '/projects', admin.l, {
    name: uniqueName('一括'),
    categoryId: cat,
  });
  createdProjects.push(proj.body.id as string);
  await t.owner.task.create({
    data: {
      projectId: proj.body.id as string,
      name: 'T',
      statusId,
      sortKey: 'a0',
      createdById: admin.user.id,
      updatedById: admin.user.id,
    },
  });
}

describe('#65 PUT /settings/statuses（一括保存）', () => {
  it('名前の変更・並べ替え・追加・削除・完了扱いの変更を1回で反映し、新しい一覧と cursor を返す', async () => {
    const before = await settings();
    const by = (n: string) => before.statuses.find((s) => s.name === n) as S;
    const audits = await auditCount('settings.status.replace');
    const r = await putStatuses(before.cursor, [
      sRow(by('完了')), // 先頭へ
      { ...sRow(by('未対応')), name: '着手前' }, // 名前の変更
      { name: '保留', isDone: false }, // 追加
      { ...sRow(by('対応済み')), isDone: true }, // 完了扱いの変更
      sRow(by('対応中')),
      // 確認済み は削除
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.items.map((s: S & { sortOrder: number }) => [s.name, s.sortOrder])).toEqual([
      ['完了', 1],
      ['着手前', 2],
      ['保留', 3],
      ['対応済み', 4],
      ['対応中', 5],
    ]);
    expect(r.body.items.every((s: { taskCount: number }) => s.taskCount === 0)).toBe(true);
    const after = await settings();
    expect(after.statuses.map((s) => s.name)).toEqual(r.body.items.map((s: S) => s.name));
    expect(r.body.cursor).toBeGreaterThanOrEqual(before.cursor + 1);
    expect(r.body.cursor).toBe(after.cursor);
    // 変更のない行は版番号を進めない
    expect(after.statuses.find((s) => s.name === '対応中')?.version).toBe(by('対応中').version + 1); // 順序が変わった
    expect(after.statuses.find((s) => s.name === '完了')?.version).toBe(by('完了').version + 1);
    // 削除した行は論理削除（行は残る）
    const gone = await t.owner.status.findUniqueOrThrow({ where: { id: by('確認済み').id } });
    expect(gone.deletedAt).not.toBeNull();
    expect(await auditCount('settings.status.replace')).toBe(audits + 1);
  });

  it('名前の入れ替え（A↔B）と連鎖（A→B・B→C）ができる', async () => {
    const before = await settings();
    const [a, b, c, ...rest] = before.statuses as S[];
    const swap = await putStatuses(before.cursor, [
      { ...sRow(a as S), name: (b as S).name },
      { ...sRow(b as S), name: (a as S).name },
      sRow(c as S),
      ...rest.map(sRow),
    ]);
    expect(swap.status, JSON.stringify(swap.body)).toBe(200);
    expect(swap.body.items.slice(0, 2).map((s: S) => s.name)).toEqual([
      (b as S).name,
      (a as S).name,
    ]);

    const mid = await settings();
    const [x, y, z, ...more] = mid.statuses as S[];
    const chain = await putStatuses(mid.cursor, [
      { ...sRow(x as S), name: (y as S).name },
      { ...sRow(y as S), name: (z as S).name },
      { ...sRow(z as S), name: '新しい名前' },
      ...more.map(sRow),
    ]);
    expect(chain.status, JSON.stringify(chain.body)).toBe(200);
    expect(chain.body.items.slice(0, 3).map((s: S) => s.name)).toEqual([
      (y as S).name,
      (z as S).name,
      '新しい名前',
    ]);
  });

  it('何も変わらない保存は 200。版番号・監査・cursor は動かない', async () => {
    const before = await settings();
    const audits = await auditCount('settings.status.replace');
    const r = await putStatuses(before.cursor, before.statuses.map(sRow));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.items.map((s: S) => s.version)).toEqual(before.statuses.map((s) => s.version));
    expect(r.body.cursor).toBe(before.cursor);
    expect(await auditCount('settings.status.replace')).toBe(audits);
  });

  it('一部が不正なら何も反映しない：名前の重複・数の範囲・完了扱いなし', async () => {
    const before = await settings();
    const rows = before.statuses.map(sRow);
    const unchanged = async () => {
      const now = await settings();
      expect(now.statuses).toEqual(before.statuses);
      expect(now.cursor).toBe(before.cursor);
    };

    // 名前の重複（他の行の変更は有効でも全体を拒否）
    const dup = await putStatuses(before.cursor, [
      { ...(rows[0] as object), name: '新名称' },
      { ...(rows[1] as object), name: '同じ' },
      { ...(rows[2] as object), name: '同じ' },
      ...rows.slice(3),
    ]);
    expectProblem(dup, 409, 'DUPLICATE_VALUE');
    expect(dup.body.errors.map((e: { field: string }) => e.field)).toEqual([
      'items[1].name',
      'items[2].name',
    ]);
    await unchanged();

    // 数：1 件・11 件
    expectProblem(await putStatuses(before.cursor, [rows[4]]), 409, 'STATUS_COUNT_OUT_OF_RANGE');
    const eleven = [
      ...rows,
      ...Array.from({ length: 6 }, (_, i) => ({ name: `追加${i}`, isDone: false })),
    ];
    expectProblem(await putStatuses(before.cursor, eleven), 409, 'STATUS_COUNT_OUT_OF_RANGE');
    await unchanged();

    // 完了扱いが1つもない
    expectProblem(
      await putStatuses(
        before.cursor,
        rows.map((r) => ({ ...r, isDone: false })),
      ),
      409,
      'STATUS_DONE_REQUIRED',
    );
    await unchanged();
  });

  it('入力の誤り：id の重複は 400 DUPLICATE、存在しない id は 400 INVALID_REFERENCE。何も反映しない', async () => {
    const before = await settings();
    const rows = before.statuses.map(sRow);
    const dup = await putStatuses(before.cursor, [...rows, rows[0]]);
    expectProblem(dup, 400, 'VALIDATION_FAILED');
    expect(dup.body.errors[0]).toMatchObject({ code: 'DUPLICATE' });
    const unknown = await putStatuses(before.cursor, [
      ...rows,
      { id: '00000000-0000-4000-8000-000000000000', version: 1, name: '幽霊', isDone: false },
    ]);
    expect(unknown.body.errors[0]).toMatchObject({
      field: 'items[5].id',
      code: 'INVALID_REFERENCE',
    });
    const noCursor = await api(t, 'PUT', '/settings/statuses', admin.l, { items: rows });
    expect(noCursor.body.errors[0]).toMatchObject({ field: 'baseCursor', code: 'REQUIRED' });
    expect((await settings()).statuses).toEqual(before.statuses);
  });

  it('版番号の違い（他の管理者が先に変更）は 409 VERSION_CONFLICT で、何も反映しない', async () => {
    const before = await settings();
    const rows = before.statuses.map(sRow);
    // 他の管理者が「対応中」の名前を先に変えた
    const mid = before.statuses.find((s) => s.name === '対応中') as S;
    expect(
      (
        await api(t, 'PATCH', `/settings/statuses/${mid.id}`, admin.l, {
          version: mid.version,
          name: '作業中',
        })
      ).status,
    ).toBe(200);
    const r = await putStatuses(
      before.cursor,
      rows.map((x, i) => (i === 0 ? { ...x, name: '別名' } : x)),
    );
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({ resource: 'status', id: mid.id });
    expect((await settings()).statuses.map((s) => s.name)).toEqual(
      before.statuses.map((s) => (s.id === mid.id ? '作業中' : s.name)),
    );
  });

  it('要求にない行が baseCursor より後に作られていたら 409（他の管理者の行を黙って削除しない）', async () => {
    const before = await settings();
    const added = await api(t, 'POST', '/settings/statuses', admin.l, { name: '他の人の状態' });
    expect(added.status).toBe(201);
    const r = await putStatuses(before.cursor, before.statuses.map(sRow));
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({ id: added.body.id });
    expect((await settings()).statuses.map((s) => s.name)).toContain('他の人の状態');

    // 読み込み直した cursor なら、同じ内容（その行を含めない）で削除できる
    const fresh = await settings();
    const ok = await putStatuses(
      fresh.cursor,
      fresh.statuses.filter((s) => s.id !== added.body.id).map(sRow),
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.items.map((s: S) => s.name)).not.toContain('他の人の状態');
  });

  it('使用中の状態は削除できない：409 STATUS_IN_USE（id・件数つき）で、何も反映しない', async () => {
    const before = await settings();
    const used = before.statuses.find((s) => s.name === '未対応') as S;
    await taskUsing(used.id);
    const before2 = await settings(); // タスクの作成で cursor が進む
    const r = await putStatuses(
      before2.cursor,
      before2.statuses
        .filter((s) => s.id !== used.id)
        .map((s) => ({ ...sRow(s), name: `${s.name}2` })),
    );
    expectProblem(r, 409, 'STATUS_IN_USE');
    expect(r.body.id).toBe(used.id);
    expect(r.body.taskCount).toBe(1);
    expect(r.body.inUse).toEqual([{ id: used.id, name: '未対応', taskCount: 1 }]);
    expect((await settings()).statuses.map((s) => s.name)).toEqual(
      before2.statuses.map((s) => s.name),
    );
  });
});

describe('#66 PUT /settings/categories（一括保存）', () => {
  /** 試験専用の区分を作る（初期の区分は他の試験のプロジェクトが使っていて、削除できないため）。 */
  async function ownCategory(): Promise<C> {
    const r = await api(t, 'POST', '/settings/categories', admin.l, { name: uniqueName('一括') });
    expect(r.status).toBe(201);
    return r.body as C;
  }

  it('追加・名前の変更・並べ替え・削除を1回で反映する。入れ替えもできる', async () => {
    const mine = await ownCategory();
    const before = await settings();
    const [a, b, c] = before.categories as C[];
    const audits = await auditCount('settings.category.replace');
    const r = await putCategories(before.cursor, [
      { ...cRow(b as C), name: (a as C).name },
      { ...cRow(a as C), name: (b as C).name },
      cRow(c as C),
      { name: '新しい区分' },
      // 試験専用の区分は削除
    ]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.items.map((x: C) => x.name)).toEqual([
      (a as C).name,
      (b as C).name,
      (c as C).name,
      '新しい区分',
    ]);
    expect(r.body.items.map((x: { sortOrder: number }) => x.sortOrder)).toEqual([1, 2, 3, 4]);
    expect(r.body.cursor).toBe((await settings()).cursor);
    expect(
      (await t.owner.category.findUniqueOrThrow({ where: { id: mine.id } })).deletedAt,
    ).not.toBeNull();
    expect(await auditCount('settings.category.replace')).toBe(audits + 1);
  });

  it('何も変わらない保存は 200。重複・使用中・版の違い・baseCursor は何も反映せず 409', async () => {
    const used = await ownCategory();
    const before = await settings();
    const rows = before.categories.map(cRow);
    const noop = await putCategories(before.cursor, rows);
    expect(noop.status).toBe(200);
    expect(noop.body.cursor).toBe(before.cursor);

    expectProblem(
      await putCategories(before.cursor, [
        { ...(rows[0] as object), name: 'X' },
        { ...(rows[1] as object), name: 'X' },
        ...rows.slice(2),
      ]),
      409,
      'DUPLICATE_VALUE',
    );
    // 版の違い：今の版から必ず違う値を作る（固定値だと、試験用 DB に累積した版と一致しうる。BUG-002）
    const first = before.categories[0] as C;
    const mismatch = await putCategories(before.cursor, [
      { ...(rows[0] as object), version: first.version + 1 },
      ...rows.slice(1),
    ]);
    expectProblem(mismatch, 409, 'VERSION_CONFLICT');
    expect(mismatch.body.conflict).toMatchObject({ id: first.id, currentVersion: first.version });

    // 使用中の区分は削除できない（アーカイブ中のプロジェクトも数える）
    const proj = await api(t, 'POST', '/projects', admin.l, {
      name: uniqueName('区分使用'),
      categoryId: used.id,
    });
    createdProjects.push(proj.body.id as string);
    await api(t, 'POST', `/projects/${proj.body.id}/archive`, admin.l, { version: 1 });
    const mid = await settings();
    const inUse = await putCategories(
      mid.cursor,
      mid.categories.filter((x) => x.id !== used.id).map(cRow),
    );
    expectProblem(inUse, 409, 'CATEGORY_IN_USE');
    expect(inUse.body.id).toBe(used.id);
    expect(inUse.body.projectCount).toBe(1);
    expect(inUse.body.inUse).toEqual([{ id: used.id, name: used.name, projectCount: 1 }]);

    // 他の管理者の新しい区分は、baseCursor が古ければ黙って削除しない
    const stale = (await settings()).cursor;
    const other = await ownCategory();
    const fresh = await settings();
    const conflict = await putCategories(
      stale,
      fresh.categories.filter((x) => x.id !== other.id).map(cRow),
    );
    expectProblem(conflict, 409, 'VERSION_CONFLICT');
    expect((await settings()).categories.map((x) => x.id)).toContain(other.id);
  });
});

describe('#65 の isDone は必須（RV2-017(c)。設計 v0.11）', () => {
  it('isDone を省略した行は 400（items[i].isDone・REQUIRED）。何も変わらない', async () => {
    const before = await settings();
    const rows: unknown[] = before.statuses.map((s) => sRow(s as S));
    rows[1] = { id: before.statuses[1]?.id, version: before.statuses[1]?.version, name: '省略' };
    const r = await putStatuses(before.cursor, rows);
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(r.body.errors).toEqual([
      expect.objectContaining({ field: 'items[1].isDone', code: 'REQUIRED' }),
    ]);
    expect((await settings()).statuses.map((s) => s.name)).toEqual(
      before.statuses.map((s) => s.name),
    );
    // 型違いは INVALID_TYPE
    const bad = await putStatuses(before.cursor, [
      { ...sRow(before.statuses[0] as S), isDone: 'true' },
    ]);
    expect(bad.body.errors[0]).toMatchObject({ field: 'items[0].isDone', code: 'INVALID_TYPE' });
  });
});

describe('一時の名前は利用者の名前と衝突しない（SEC-080 ②）', () => {
  /** 以前の一時の名前（'~' ＋ id の先頭20桁）。利用者が同じ名前を作っていた場合の再現用。 */
  const oldTemp = (id: string) => `~${id.replace(/-/g, '').slice(0, 20)}`;

  it('状態：A↔B の入れ替えは、~＋id の名前の行があっても成功する', async () => {
    const before = await settings();
    const [a, b, ...rest] = before.statuses as S[];
    // 以前の一時の名前と同じ名前の状態を、利用者が作っておく
    const decoyRows: unknown[] = [
      ...before.statuses.map((s) => sRow(s as S)),
      { name: oldTemp((a as S).id), isDone: false },
    ];
    const decoy = await putStatuses(before.cursor, decoyRows);
    expect(decoy.status, JSON.stringify(decoy.body)).toBe(200);
    const mid = await settings();
    const rows = mid.statuses as S[];
    const ia = rows.findIndex((s) => s.id === a?.id);
    const ib = rows.findIndex((s) => s.id === b?.id);
    const swapped = rows.map((s, i) =>
      i === ia
        ? { ...sRow(s), name: (rows[ib] as S).name }
        : i === ib
          ? { ...sRow(s), name: (rows[ia] as S).name }
          : sRow(s),
    );
    const r = await putStatuses(mid.cursor, swapped);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = (await settings()).statuses;
    expect(after.find((s) => s.id === a?.id)?.name).toBe((rows[ib] as S).name);
    expect(after.find((s) => s.id === b?.id)?.name).toBe((rows[ia] as S).name);
    expect(after.some((s) => s.name === oldTemp((a as S).id))).toBe(true); // 利用者の行はそのまま
    expect(rest.length).toBeGreaterThan(0);
  });

  it('区分：同じ（~＋id の名前の行があっても入れ替えられる）', async () => {
    const before = await settings();
    const [a, b] = before.categories as C[];
    const decoy = await putCategories(before.cursor, [
      ...before.categories.map((c) => cRow(c as C)),
      { name: oldTemp((a as C).id) },
    ]);
    expect(decoy.status, JSON.stringify(decoy.body)).toBe(200);
    const mid = await settings();
    const rows = mid.categories as C[];
    const ia = rows.findIndex((c) => c.id === a?.id);
    const ib = rows.findIndex((c) => c.id === b?.id);
    const swapped = rows.map((c, i) =>
      i === ia
        ? { ...cRow(c), name: (rows[ib] as C).name }
        : i === ib
          ? { ...cRow(c), name: (rows[ia] as C).name }
          : cRow(c),
    );
    const r = await putCategories(mid.cursor, swapped);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = (await settings()).categories;
    expect(after.find((c) => c.id === a?.id)?.name).toBe((rows[ib] as C).name);
    expect(after.find((c) => c.id === b?.id)?.name).toBe((rows[ia] as C).name);
  });

  it('一時の名前の先頭（U+2060）は、1行の項目の入力では作れない文字', async () => {
    const before = await settings();
    const name = `${String.fromCodePoint(0x2060)}${oldTemp('x').slice(1)}`;
    const r = await putCategories(before.cursor, [
      ...before.categories.map((c) => cRow(c as C)),
      { name },
    ]);
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(r.body.errors[0]).toMatchObject({ code: 'INVALID_FORMAT' });
  });
});
