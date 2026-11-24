/**
 * 状態の全遷移（TC-118。REQ-018）とかんばんの 41 件（TC-126。REQ-026）の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 実行：pnpm --filter @app/api test:db
 * 試験が作ったタスクは、自分のプロジェクトのものだけを後始末で消す（他のファイルの試験の行に触れない）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-support/db-app.js';
import { api, newAdmin, newUser, uniqueName, type Actor } from '../test-support/api.js';

let t: TestApp;
let admin: Actor;
let member: Actor;
let statuses: { id: string; name: string; isDone: boolean }[];
const projectIds: string[] = [];

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  // 初期データ（0005）の 5 つ＝有効な状態のうち、作られた順（created_at）が最も古い 5 つ。
  // 他の試験や利用者が足した状態（あとから作られる）が残っていても、合否が変わらないようにする（RVT7-003）。
  // 取れた件数 N で N × (N − 1) 通りを確かめる（既定は N = 5 で 20 通り）。
  const seeded = await t.owner.status.findMany({
    where: { deletedAt: null },
    orderBy: [{ createdAt: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
    take: 5,
    select: { id: true, name: true, isDone: true, sortOrder: true },
  });
  statuses = [...seeded]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .map(({ id, name, isDone }) => ({ id, name, isDone }));
  expect(statuses.length, '初期の状態が 3 つ以上ある').toBeGreaterThanOrEqual(3);
  expect(statuses.some((s) => s.isDone)).toBe(true);
  expect(statuses.some((s) => !s.isDone)).toBe(true);
});

afterAll(async () => {
  await t.owner.task.deleteMany({ where: { projectId: { in: projectIds } } });
  await t.close();
});

async function newProject(): Promise<string> {
  const categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
  const r = await api(t, 'POST', '/projects', admin.l, {
    name: uniqueName('遷移試験'),
    categoryId,
  });
  expect(r.status).toBe(201);
  const id = r.body.id as string;
  projectIds.push(id);
  const m = await api(t, 'POST', `/projects/${id}/members`, admin.l, { userId: member.user.id });
  expect([200, 201]).toContain(m.status);
  return id;
}

async function mk(projectId: string, extra: Record<string, unknown> = {}) {
  const r = await api(t, 'POST', '/tasks', admin.l, { projectId, name: uniqueName('T'), ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

const updateRows = async (taskId: string) =>
  (
    await t.owner.changeHistory.findMany({
      where: { entityId: taskId, operation: 'update' },
      orderBy: { id: 'asc' },
    })
  ).map((h) => h.fieldName);

/** 取れた状態の N 件の、N × (N − 1) 通りの直接遷移（beforeAll のあとに呼ぶ）。 */
function pairs(): [number, number][] {
  const out: [number, number][] = [];
  for (let f = 0; f < statuses.length; f++)
    for (let to = 0; to < statuses.length; to++) if (f !== to) out.push([f, to]);
  return out;
}

type Via = 'PATCH' | 'move';

/** 全 20 通りを順に行い、結果（版・状態・進捗率・履歴・列の末尾）を確かめる。 */
async function runAllPairs(via: Via): Promise<void> {
  const projectId = await newProject();
  for (const [f, to] of pairs()) {
    const from = statuses[f]!;
    const dest = statuses[to]!;
    const label = `${via}：${from.name}→${dest.name}`;
    const startProgress = from.isDone ? 100 : 30;
    const task = await mk(projectId, { statusId: from.id, progress: startProgress });
    const r =
      via === 'PATCH'
        ? await api(t, 'PATCH', `/tasks/${task.id}`, member.l, { version: 1, statusId: dest.id })
        : await api(t, 'POST', `/tasks/${task.id}/move`, member.l, {
            version: 1,
            statusId: dest.id,
          });
    expect(r.status, label).toBe(200);
    expect(r.body.version, label).toBe(2);
    expect(r.body.status.id, label).toBe(dest.id);
    // 完了扱いへは 100。完了扱いから戻しても自動では変わらない（データ編 J-5）
    expect(r.body.progress, label).toBe(dest.isDone ? 100 : startProgress);
    const progressChanged = dest.isDone && startProgress !== 100;
    expect(await updateRows(task.id), label).toEqual(
      progressChanged ? ['status', 'progress'] : ['status'],
    );
    const k = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, admin.l);
    const col = k.body.columns.find((c: { status: { id: string } }) => c.status.id === dest.id);
    expect(col.cards.at(-1).id, label).toBe(task.id);
  }
}

describe('TC-118：状態の直接遷移（5 段階の全 20 通り）', () => {
  it('組み合わせは N × (N − 1) 通り（初期の 5 状態なら 20 通り）', () => {
    const n = statuses.length;
    expect(pairs()).toHaveLength(n * (n - 1));
  });

  it('[TC-118a] PATCH：全 20 通りが成功し、版が上がり、完了扱いへ移したときだけ進捗率 100。履歴に状態の行。移動先の列の末尾', async () => {
    await runAllPairs('PATCH');
  }, 120_000);

  it('[TC-118b] move：全 20 通りが成功し、PATCH と同じ結果（版・進捗率・履歴・列の末尾）', async () => {
    await runAllPairs('move');
  }, 120_000);

  it('[TC-118c] 完了→対応中（受入基準の例）：進捗率は 100 のまま、担当・工数など他の項目は変わらない。列内の他のカードは動かない', async () => {
    const projectId = await newProject();
    const done = statuses.find((s) => s.isDone)!;
    const working = statuses[1]!;
    const other = await mk(projectId, { statusId: working.id });
    const task = await mk(projectId, {
      statusId: done.id,
      progress: 100,
      plannedHours: '2',
      plannedAssigneeId: member.user.id,
    });
    const r = await api(t, 'PATCH', `/tasks/${task.id}`, member.l, {
      version: 1,
      statusId: working.id,
    });
    expect(r.body).toMatchObject({
      progress: 100,
      plannedHours: '2.00',
      plannedAssignee: { id: member.user.id },
      status: { id: working.id },
    });
    const k = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, admin.l);
    const col = k.body.columns.find((c: { status: { id: string } }) => c.status.id === working.id);
    expect(col.cards.map((c: { id: string }) => c.id)).toEqual([other.id, task.id]);
    expect(col.cards[0].version).toBe(1);
  });
});

describe('TC-126：かんばんの 1 列に 41 件（旧 40 件の上限なし）', () => {
  it('[TC-126a] 先頭の状態に 41 件・別の状態に 3 件・もう一つは 0 件：count と cards の件数が一致。登録順', async () => {
    const projectId = await newProject();
    const s0 = statuses[0]!;
    const s1 = statuses[1]!;
    const s2 = statuses[2]!;
    const ids0: string[] = [];
    for (let i = 0; i < 41; i++) ids0.push((await mk(projectId, { statusId: s0.id })).id);
    for (let i = 0; i < 3; i++) await mk(projectId, { statusId: s1.id });
    const k = await api(t, 'GET', `/views/kanban?projectId=${projectId}`, member.l);
    expect(k.status).toBe(200);
    const col = (id: string) =>
      k.body.columns.find((c: { status: { id: string } }) => c.status.id === id);
    expect(col(s0.id).count).toBe(41);
    expect(col(s0.id).cards).toHaveLength(41);
    expect(col(s0.id).cards.map((c: { id: string }) => c.id)).toEqual(ids0);
    expect(col(s1.id).count).toBe(3);
    expect(col(s1.id).cards).toHaveLength(3);
    expect(col(s2.id).count).toBe(0);
    expect(col(s2.id).cards).toEqual([]);
  }, 120_000);
});
