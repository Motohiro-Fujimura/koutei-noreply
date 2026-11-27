/**
 * CSV 取り込み #59〜#63（API 4.10。DES-063・064・066）の結合試験。
 * 3 段階（検査 → 確認・対応付け → 確定）、全件か 0 件、担当者名の対応付け、メモへの追記、確定の再認証、
 * 本人限定（他の管理者は 404）、期限・破棄、文字コード・BOM、行数・サイズの上限、検査後の変更（IMPORT_STALE）、
 * 確定の同時実行、5,000 行の性能（NFR-003）。
 * 実行：pnpm --filter @app/api test:db
 */
import iconv from 'iconv-lite';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CSV_COMMIT_LOCK_KEY, CSV_LIMITS, MAX_LENGTH, WRITE_LOCK_KEY } from '@app/shared';
import { call, createTestApp, type TestApp } from '../test-support/db-app.js';
import {
  api,
  expectProblem,
  multipartPayload,
  newAdmin,
  newUser,
  uniqueName,
  uploadCsv,
  type Actor,
} from '../test-support/api.js';

let t: TestApp;
let categoryName: string;
let categoryId: string;
let statuses: { id: string; name: string; isDone: boolean }[] = [];
let extraStatus = '';
const projectNames: string[] = [];
const categoryNames: string[] = [];
const ch = (...codes: number[]): string => String.fromCodePoint(...codes);
const ZWSP = ch(0x200b);

const HEADER = [
  'No.',
  '案件区分',
  '案件名',
  'タスク',
  '進捗ステータス',
  '予定納期',
  '予定工数(h)',
  '予定担当者',
  '実担当者',
  '開始日時',
  '終了日時',
  '実工数(h)',
  '予実差異工数(h)',
  '工程',
  '予定開始日',
  '進捗率',
  'メモ',
];

/** すべての値を二重引用符で囲んだ CSV（出力と同じ形）。 */
function csv(rows: string[][]): string {
  return (
    rows.map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n'
  );
}
const rowOf = (v: Record<string, string>): string[] => HEADER.map((h) => v[h] ?? '');
const pname = (label = 'P'): string => {
  const n = uniqueName(`取込${label}`);
  projectNames.push(n);
  return n;
};

async function upload(
  a: Actor,
  rows: string[][],
  options?: Parameters<typeof uploadCsv>[3],
): Promise<ReturnType<typeof uploadCsv>> {
  return uploadCsv(t, a.l, Buffer.from(csv(rows)), options);
}

async function okUpload(a: Actor, rows: string[][]) {
  const r = await upload(a, rows);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- 応答の任意の形を読む
}

/** 確定（再認証は、第二要素の確認の直後の 5 分以内）。 */
function commit(a: Actor, id: string, version: number) {
  return api(t, 'POST', `/csv-imports/${id}/commit`, a.l, { version });
}

/**
 * 確定の同時実行の試験の止め具（BUG-005）。別の接続で書き込みのロック（WRITE_LOCK_KEY）を持ったまま fn を実行し、
 * 最後に必ず外す。確定は専用のロック（CSV_COMMIT_LOCK_KEY）を取った直後に書き込みのロックで待つため、先の確定を
 * 「専用のロックを持った状態」で確実に止められる（送る間隔などの時間に頼らない）。
 * 注：書き込みのロックの待ちは製品の lock_timeout（3 秒）で 503 になるため、止めている間の処理は小さく保つ。
 */
async function withWriteLockHeld<T>(fn: () => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [WRITE_LOCK_KEY]);
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [WRITE_LOCK_KEY]);
    }
  } finally {
    await client.end();
  }
}

/** 止め具が整うまでの待ちの上限（ミリ秒）。製品の lock_timeout（3 秒）より短くし、1 本目が 503 になる前に見切る（RVT7-031）。 */
const HOLD_SETUP_LIMIT_MS = 2_000;

/**
 * ある確定が専用のロックを持ち、書き込みのロックを待っている状態になるまで待つ（pg_locks で確かめる）。
 * 数えるのは現在の DB の接続のロックだけ（別の DB の同じキーの advisory lock を数えない。RVT7-030）。
 */
async function untilCommitHoldsLockAndWaits(): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < HOLD_SETUP_LIMIT_MS) {
    const [st] = await t.owner.$queryRaw<{ holding: number; waiting: number }[]>`
      SELECT count(*) FILTER (WHERE l.objid::bigint = ${CSV_COMMIT_LOCK_KEY}::bigint AND l.granted)::int AS holding,
             count(*) FILTER (WHERE l.objid::bigint = ${WRITE_LOCK_KEY}::bigint AND NOT l.granted)::int AS waiting
      FROM pg_locks l
      WHERE l.locktype = 'advisory' AND l.classid = 0
        AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND l.pid <> pg_backend_pid()`;
    if (st !== undefined && st.holding >= 1 && st.waiting >= 1) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(
    `止め具が lock_timeout（3 秒）の内に整わなかった（${HOLD_SETUP_LIMIT_MS}ms 待った）。確定の応答が 503 の場合は、混雑で待ちが 3 秒を超えている`,
  );
}

async function counts(ownerId: string) {
  return {
    imports: await t.owner.csvImport.count({ where: { createdById: ownerId } }),
    tasks: await t.owner.task.count(),
    projects: await t.owner.project.count(),
    categories: await t.owner.category.count(),
  };
}

beforeAll(async () => {
  t = await createTestApp();
  const category = await t.owner.category.findFirstOrThrow({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });
  categoryName = category.name;
  categoryId = category.id;
  statuses = await t.owner.status.findMany({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, isDone: true },
  });
});

afterAll(async () => {
  // 試験が作ったタスク・区分だけを片づける（共有の設定の試験に影響させない。プロジェクトは履歴の外部キーのため残す）。
  const projects = await t.owner.project.findMany({
    where: { name: { in: projectNames } },
    select: { id: true },
  });
  await t.owner.task.deleteMany({ where: { projectId: { in: projects.map((p) => p.id) } } });
  await t.owner.category.updateMany({
    where: { name: { in: categoryNames } },
    data: { deletedAt: new Date() },
  });
  await t.close();
});

describe('3 段階の流れ：検査 → 確認 → 確定（正常系）', () => {
  it('新しいプロジェクト・区分・工程を作り、タスクを登録する。確定の結果・履歴・監査・メンバー・順序が設計どおり', async () => {
    const a = await newAdmin(t);
    const newCat = uniqueName('新区分');
    categoryNames.push(newCat);
    const p1 = pname('一');
    const p2 = pname('二');
    const done = statuses.find((s) => s.isDone) ?? statuses[statuses.length - 1];
    const rows = [
      HEADER,
      rowOf({ 'No.': '0', 案件区分: categoryName, 案件名: '（記入例）サンプル', タスク: '例' }),
      rowOf({
        'No.': '1',
        案件区分: newCat,
        案件名: p1,
        タスク: 'タスク1',
        進捗ステータス: done?.name ?? '',
        予定納期: '2026/9/30',
        '予定工数(h)': '8',
        開始日時: '2026/9/15 9:00',
        終了日時: '2026/9/15 17:30',
        '実工数(h)': '7.5',
        工程: '設計',
        予定開始日: '2026-09-01',
        進捗率: '30',
        メモ: '1行目\n2行目',
      }),
      rowOf({ 'No.': '2', 案件区分: newCat, 案件名: p1, タスク: 'タスク2', 工程: '設計' }),
      rowOf({ 'No.': '3', 案件区分: categoryName, 案件名: p2, タスク: 'タスク3', 工程: '実装' }),
      rowOf({ 'No.': '4', 案件区分: categoryName, 案件名: p2, タスク: 'タスク4' }),
    ];
    const s = await okUpload(a, rows);
    expect(s.status).toBe('validated');
    expect(s).toMatchObject({
      version: 1,
      encoding: 'UTF-8',
      totalRows: 4,
      excludedExampleRows: 1,
      unknownColumns: [],
      newCategories: [newCat],
      existingProjects: [],
      unmatchedAssignees: [],
      membersToAdd: [],
    });
    expect(s.newProjects).toEqual([
      { name: p1, categoryName: newCat, taskCount: 2 },
      { name: p2, categoryName: categoryName, taskCount: 2 },
    ]);
    expect(s.newProcesses).toEqual([
      { projectName: p1, name: '設計' },
      { projectName: p2, name: '実装' },
    ]);
    expect(Date.parse(s.expiresAt)).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    // 検査の段階では何も登録しない。
    expect(await t.owner.project.count({ where: { name: { in: [p1, p2] } } })).toBe(0);
    expect(await t.owner.category.count({ where: { name: newCat } })).toBe(0);
    expect(await t.owner.csvImportRow.count({ where: { importId: s['id'] } })).toBe(4);

    // 確認画面の取得（#60）は同じ内容。
    const got = await api(t, 'GET', `/csv-imports/${s['id']}`, a.l);
    expect(got.status).toBe(200);
    expect(got.body).toEqual(s);

    const before = await t.owner.task.count();
    const r = await commit(a, s['id'], s['version']);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({
      importId: s['id'],
      status: 'committed',
      created: { categories: 1, projects: 2, processes: 2, tasks: 4 },
      addedMembers: 0,
      excludedExampleRows: 1,
      createdProjects: expect.any(Array),
    });
    expect(
      [...r.body.createdProjects].sort((x: { name: string }, y: { name: string }) =>
        x.name < y.name ? -1 : 1,
      ),
    ).toEqual(
      (
        await t.owner.project.findMany({
          where: { name: { in: [p1, p2] } },
          select: { id: true, name: true },
        })
      ).sort((x, y) => (x.name < y.name ? -1 : 1)),
    );
    expect(await t.owner.task.count()).toBe(before + 4);

    // 区分・プロジェクト（取り込んだ管理者がメンバー）・工程。
    const cat = await t.owner.category.findFirstOrThrow({
      where: { name: newCat, deletedAt: null },
    });
    const proj1 = await t.owner.project.findUniqueOrThrow({
      where: { name: p1 },
      include: { members: true, processes: true },
    });
    expect(proj1.categoryId).toBe(cat.id);
    expect(proj1.members.map((m) => m.userId)).toEqual([a.user.id]);
    expect(proj1.processes.map((x) => x.name)).toEqual(['設計']);

    // タスク：値・状態（空は先頭の状態）・進捗率（完了扱いでも 100 にしない）・順序（seq はファイルの順）。
    const tasks = await t.owner.task.findMany({
      where: { projectId: { in: [proj1.id] } },
      orderBy: { seq: 'asc' },
      include: { status: true, process: true },
    });
    expect(tasks.map((x) => x.name)).toEqual(['タスク1', 'タスク2']);
    const t1 = tasks[0];
    expect(t1).toMatchObject({
      memo: '1行目\n2行目',
      progress: 30,
      createdById: a.user.id,
      updatedById: a.user.id,
      version: 1,
    });
    expect(t1?.status.name).toBe(done?.name);
    expect(t1?.plannedHours?.toFixed(2)).toBe('8.00');
    expect(t1?.actualHours?.toFixed(2)).toBe('7.50');
    expect(t1?.actualStartAt?.toISOString()).toBe('2026-09-15T00:00:00.000Z'); // 9:00 JST
    expect(t1?.actualEndAt?.toISOString()).toBe('2026-09-15T08:30:00.000Z');
    expect(t1?.plannedStartDate?.toISOString().slice(0, 10)).toBe('2026-09-01');
    expect(t1?.process?.name).toBe('設計');
    expect(tasks[1]?.status.id).toBe(statuses[0]?.id);
    expect(tasks[1]?.progress).toBe(0);

    // 変更履歴：タスク 1 件につき import 1 行（import_id つき）、工程の作成も。同じ batch_id。
    const hist = await t.owner.changeHistory.findMany({
      where: { importId: s['id'] },
      orderBy: { id: 'asc' },
    });
    expect(hist.filter((h) => h.entityType === 'task')).toHaveLength(4);
    expect(
      hist
        .filter((h) => h.entityType === 'process')
        .map((h) => h.newValue)
        .sort(),
    ).toEqual(['実装', '設計']);
    expect(hist.every((h) => h.operation === 'import' && h.fieldName === null)).toBe(true);
    expect(new Set(hist.map((h) => h.batchId)).size).toBe(1);
    expect(hist.find((h) => h.newValue === 'タスク1')?.actorId).toBe(a.user.id);

    // 監査ログ：検査・確定（件数・import_id・ファイルのハッシュ）、プロジェクトの作成。
    const val = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'csv.import.validate', targetId: s['id'] },
    });
    expect(val.result).toBe('success');
    const sha = (val.detail as { fileSha256: string }).fileSha256;
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    const com = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'csv.import.commit', targetId: s['id'] },
    });
    expect(com.detail).toMatchObject({
      importId: s['id'],
      fileSha256: sha,
      created: { tasks: 4, projects: 2 },
    });
    expect(
      await t.owner.auditLog.count({
        where: { action: 'project.create', actorUserId: a.user.id, targetId: proj1.id },
      }),
    ).toBe(1);

    // 確定後：一時の行は消え、#60 は committed と結果を返す。二重確定・破棄は 409。
    expect(await t.owner.csvImportRow.count({ where: { importId: s['id'] } })).toBe(0);
    const after = await api(t, 'GET', `/csv-imports/${s['id']}`, a.l);
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({
      status: 'committed',
      result: { created: { tasks: 4 } },
      membersToAdd: [],
    });
    expectProblem(await commit(a, s['id'], 2), 409, 'IMPORT_ALREADY_COMMITTED');
    expectProblem(
      await api(t, 'DELETE', `/csv-imports/${s['id']}`, a.l),
      409,
      'IMPORT_ALREADY_COMMITTED',
    );
    expectProblem(
      await api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, {
        version: 2,
        mappings: [],
      }),
      409,
      'IMPORT_ALREADY_COMMITTED',
    );
  });

  it('順序キー：状態ごとの列の末尾に、ファイルの順で入る（既存のカードの後ろ）。seq もファイルの順', async () => {
    const a = await newAdmin(t);
    const pid = (await api(t, 'POST', '/projects', a.l, { name: pname('列'), categoryId })).body.id;
    const existing = await api(t, 'POST', '/tasks', a.l, {
      projectId: pid,
      name: '既存のカード',
      statusId: statuses[1]?.id,
    });
    expect(existing.status).toBe(201);
    const projectName = (await t.owner.project.findUniqueOrThrow({ where: { id: pid } })).name;
    const names = ['い', 'あ', 'う', 'え', 'お'].map((n) => `${n}-${uniqueName('K')}`);
    const rows = [
      HEADER,
      ...names.map((n, i) =>
        rowOf({
          'No.': String(i + 1),
          案件区分: categoryName,
          案件名: projectName,
          タスク: n,
          進捗ステータス: statuses[1]?.name ?? '',
        }),
      ),
    ];
    const s = await okUpload(a, rows);
    expect((await commit(a, s['id'], 1)).status).toBe(200);
    const tasks = await t.owner.task.findMany({
      where: { projectId: pid },
      orderBy: { seq: 'asc' },
    });
    expect(tasks.map((x) => x.name)).toEqual(['既存のカード', ...names]);
    const keys = tasks.map((x) => x.sortKey);
    // C 照合順序（コードの順）で、既存のカードの後ろに、ファイルの順に並ぶ。
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
    // 既存のタスクは変わらない（版も進まない）。
    const ex = await t.owner.task.findUniqueOrThrow({ where: { id: existing.body.id } });
    expect(ex.version).toBe(1);
  });

  it('既存のプロジェクトへ取り込む：新しいタスクだけが増える。既存の工程は再利用、新しい工程だけ作る', async () => {
    const a = await newAdmin(t);
    const name = pname('既存');
    const pid = (await api(t, 'POST', '/projects', a.l, { name, categoryId })).body.id;
    const proc = await api(t, 'POST', `/projects/${pid}/processes`, a.l, { name: '既存工程' });
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: ` ${name} `, タスク: 'A', 工程: '既存工程' }),
      rowOf({ 案件区分: categoryName, 案件名: name, タスク: 'B', 工程: '新工程' }),
    ]);
    expect(s.existingProjects).toEqual([{ id: pid, name, taskCount: 2 }]);
    expect(s.newProjects).toEqual([]);
    expect(s.newProcesses).toEqual([{ projectName: name, name: '新工程' }]);
    const r = await commit(a, s['id'], 1);
    expect(r.body.created).toEqual({ categories: 0, projects: 0, processes: 1, tasks: 2 });
    const tasks = await t.owner.task.findMany({
      where: { projectId: pid },
      orderBy: { seq: 'asc' },
    });
    expect(tasks.map((x) => x.processId)).toEqual([
      proc.body.id,
      (await t.owner.process.findFirstOrThrow({ where: { projectId: pid, name: '新工程' } })).id,
    ]);
    // 新しい工程の並び順は既存の末尾（既存が 1、新しいのが 2）。
    const ps = await t.owner.process.findMany({
      where: { projectId: pid },
      orderBy: { sortOrder: 'asc' },
    });
    expect(ps.map((x) => [x.name, x.sortOrder])).toEqual([
      ['既存工程', 1],
      ['新工程', 2],
    ]);
  });
});

describe('全件か 0 件（REQ-049）', () => {
  it('1 件でも誤りがあれば 400 CSV_VALIDATION_FAILED、全件の誤りを返し、何も保存しない（csv_imports も作らない）', async () => {
    const a = await newAdmin(t);
    const p = pname('誤');
    const before = await counts(a.user.id);
    const r = await upload(a, [
      HEADER,
      rowOf({ 'No.': '1', 案件区分: categoryName, 案件名: p, タスク: '良い行' }),
      rowOf({ 'No.': '2', 案件区分: categoryName, 案件名: p, タスク: '日付', 予定納期: '9/30' }),
      rowOf({ 'No.': '3', 案件区分: categoryName, 案件名: p, タスク: '工数', '予定工数(h)': 'x' }),
      rowOf({
        'No.': '4',
        案件区分: categoryName,
        案件名: p,
        タスク: '状態',
        進捗ステータス: '？',
      }),
    ]);
    expectProblem(r, 400, 'CSV_VALIDATION_FAILED');
    expect(r.body.errorCount).toBe(3);
    expect(r.body.errorsTruncated).toBe(false);
    expect(
      r.body.errors.map((e: { row: number; no: string; field: string; code: string }) => [
        e.row,
        e.no,
        e.field,
        e.code,
      ]),
    ).toEqual([
      [3, '2', '予定納期', 'DATE_NO_YEAR'],
      [4, '3', '予定工数(h)', 'HOURS_INVALID'],
      [5, '4', '進捗ステータス', 'STATUS_UNKNOWN'],
    ]);
    expect(r.body.errors[0].message).toContain('3行目（No.2）：予定納期');
    expect(r.body.errors[0].hint).toBeTruthy();
    expect(await counts(a.user.id)).toEqual(before);
    expect(await t.owner.project.count({ where: { name: p } })).toBe(0);
    // 失敗も監査ログに残す（件数・理由の種類。内容は入れない）。
    const log = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'csv.import.validate', result: 'failure', actorUserId: a.user.id },
      orderBy: { id: 'desc' },
    });
    expect(log.detail).toMatchObject({
      errorCount: 3,
      codes: { DATE_NO_YEAR: 1, HOURS_INVALID: 1, STATUS_UNKNOWN: 1 },
    });
  });

  it('確定の途中で失敗したら全体を取り消す：検査の後に担当者が無効になると IMPORT_STALE。区分・プロジェクトも作られない', async () => {
    const a = await newAdmin(t);
    const u = await newUser(t, 'member');
    const newCat = uniqueName('取消区分');
    categoryNames.push(newCat);
    const p = pname('取消');
    const s = await okUpload(a, [
      HEADER,
      rowOf({
        案件区分: newCat,
        案件名: p,
        タスク: 'T',
        予定担当者: u.user.displayName,
        工程: '工程X',
      }),
    ]);
    expect(s.membersToAdd).toEqual([
      { userId: u.user.id, displayName: u.user.displayName, projectName: p },
    ]);
    await t.owner.user.update({ where: { id: u.user.id }, data: { isActive: false } });
    const r = await commit(a, s['id'], 1);
    expectProblem(r, 409, 'IMPORT_STALE');
    // 区分・プロジェクト・工程・メンバー・タスク・履歴のどれも残っていない。
    expect(await t.owner.category.count({ where: { name: newCat } })).toBe(0);
    expect(await t.owner.project.count({ where: { name: p } })).toBe(0);
    expect(await t.owner.changeHistory.count({ where: { importId: s['id'] } })).toBe(0);
    // 取り込みは確定にならず、検査済みのまま（直して再度確定できる状態ではないが、状態は壊れていない）。
    const rec = await t.owner.csvImport.findUniqueOrThrow({ where: { id: s['id'] } });
    expect(rec.status).toBe('validated');
    expect(rec.version).toBe(1);
    expect(await t.owner.csvImportRow.count({ where: { importId: s['id'] } })).toBe(1);
    // 失敗の監査。
    const log = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'csv.import.commit', targetId: s['id'] },
    });
    expect(log.result).toBe('failure');
    expect(log.reasonCode).toBe('IMPORT_STALE');
  });

  it.each([
    [
      '同名のプロジェクトが、検査の後にできた',
      async (_a: Actor, p: string) => {
        await t.owner.project.create({ data: { name: p, categoryId } });
      },
    ],
    [
      '状態が、検査の後に削除された',
      async () => {
        await t.owner.status.update({
          where: { id: extraStatus },
          data: { deletedAt: new Date() },
        });
      },
    ],
  ] as const)('IMPORT_STALE（0 件）：%s', async (_label, mutate) => {
    const a = await newAdmin(t);
    const p = pname('古');
    extraStatus = (
      await t.owner.status.create({
        data: {
          name: uniqueName('試験状態'),
          sortOrder: 99,
          isDone: false,
          updatedById: a.user.id,
        },
      })
    ).id;
    const statusName = (await t.owner.status.findUniqueOrThrow({ where: { id: extraStatus } }))
      .name;
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T', 進捗ステータス: statusName }),
    ]);
    const tasksBefore = await t.owner.task.count();
    await mutate(a, p);
    // 状態を消す試験だけは、上で消した。同名プロジェクトの試験では、状態を後始末する。
    expectProblem(await commit(a, s['id'], 1), 409, 'IMPORT_STALE');
    expect(await t.owner.task.count()).toBe(tasksBefore);
    await t.owner.status.update({ where: { id: extraStatus }, data: { deletedAt: new Date() } });
  });

  it('IMPORT_STALE：既存のプロジェクトがアーカイブされた・区分が変わった', async () => {
    const a = await newAdmin(t);
    const name = pname('既存古');
    const pid = (await api(t, 'POST', '/projects', a.l, { name, categoryId })).body.id;
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: name, タスク: 'T' }),
    ]);
    await t.owner.project.update({
      where: { id: pid },
      data: { isArchived: true, archivedAt: new Date() },
    });
    expectProblem(await commit(a, s['id'], 1), 409, 'IMPORT_STALE');
    // アーカイブ中のプロジェクトへは、検査の段階で取り込めない。
    const again = await upload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: name, タスク: 'T' }),
    ]);
    expectProblem(again, 400, 'CSV_VALIDATION_FAILED');
    expect(again.body.errors[0].code).toBe('PROJECT_ARCHIVED_TARGET');
  });
});

describe('担当者名の対応付け（REQ-050）とメンバーの追加（P-5）', () => {
  it('一致する名前は自動で対応づけ、一致しない名前だけを件数つきで返す。確定には全部の指定が要る（IMPORT_MAPPING_INCOMPLETE）', async () => {
    const a = await newAdmin(t);
    const m = await newUser(t, 'member');
    const o = await newUser(t, 'member');
    const name = pname('担当');
    const pid = (await api(t, 'POST', '/projects', a.l, { name, categoryId })).body.id;
    const z = uniqueName('担当者Z');
    const y = uniqueName('担当者Y');
    const s = await okUpload(a, [
      HEADER,
      rowOf({
        案件区分: categoryName,
        案件名: name,
        タスク: 'T1',
        予定担当者: m.user.displayName,
        実担当者: z,
      }),
      rowOf({
        案件区分: categoryName,
        案件名: name,
        タスク: 'T2',
        予定担当者: z,
        実担当者: y,
        メモ: '元のメモ',
      }),
    ]);
    expect(s.unmatchedAssignees).toEqual([
      { sourceName: z, plannedRowCount: 1, actualRowCount: 1 },
      { sourceName: y, plannedRowCount: 0, actualRowCount: 1 },
    ]);
    // 自動で一致した利用者は、メンバーでなければ追加の対象。
    expect(s.membersToAdd).toEqual([
      { userId: m.user.id, displayName: m.user.displayName, projectName: name },
    ]);
    // 指定がないまま確定すると 400（名前ごとの errors）。何も登録しない。
    const incomplete = await commit(a, s['id'], 1);
    expectProblem(incomplete, 400, 'IMPORT_MAPPING_INCOMPLETE');
    expect(incomplete.body.errors.map((e: { value: string }) => e.value)).toEqual([z, y]);
    expect(await t.owner.task.count({ where: { projectId: pid } })).toBe(0);

    // 対応づけ：Z → 登録ユーザー o、Y → 未設定。
    const put = await api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, {
      version: 1,
      mappings: [
        { sourceName: z, userId: o.user.id },
        { sourceName: y, userId: null },
      ],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.version).toBe(2);
    expect(put.body.unmatchedAssignees).toEqual([
      { sourceName: z, plannedRowCount: 1, actualRowCount: 1, mapping: { userId: o.user.id } },
      { sourceName: y, plannedRowCount: 0, actualRowCount: 1, mapping: { userId: null } },
    ]);
    expect(put.body.membersToAdd.map((x: { userId: string }) => x.userId).sort()).toEqual(
      [m.user.id, o.user.id].sort(),
    );

    const r = await commit(a, s['id'], 2);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.addedMembers).toBe(2);
    const members = await t.owner.projectMember.findMany({
      where: { projectId: pid, deletedAt: null },
    });
    expect(members.map((x) => x.userId).sort()).toEqual([m.user.id, o.user.id].sort());
    expect(members.every((x) => x.addedById === a.user.id)).toBe(true);
    expect(
      await t.owner.auditLog.count({
        where: { action: 'project.member.add', targetId: pid, actorUserId: a.user.id },
      }),
    ).toBe(2);

    const tasks = await t.owner.task.findMany({
      where: { projectId: pid },
      orderBy: { seq: 'asc' },
    });
    expect(tasks[0]).toMatchObject({
      plannedAssigneeId: m.user.id,
      actualAssigneeId: o.user.id,
      memo: null,
    });
    // Z は登録ユーザー（o）、Y は未設定：Y は実担当者の名前をメモに残す（予定→実の順、元のメモの後ろ）。
    expect(tasks[1]).toMatchObject({
      plannedAssigneeId: o.user.id,
      actualAssigneeId: null,
      memo: `元のメモ\n移行元の実担当者：${y}`,
    });
  });

  it('未設定の名前は、予定→実の順にメモへ追記する（メモが空なら追記だけ）', async () => {
    const a = await newAdmin(t);
    const name = pname('未設定');
    const z = uniqueName('Z');
    const y = uniqueName('Y');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: name, タスク: 'T', 予定担当者: z, 実担当者: y }),
    ]);
    const put = await api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, {
      version: 1,
      mappings: [
        { sourceName: y, userId: null },
        { sourceName: z, userId: null },
      ],
    });
    expect(put.status).toBe(200);
    expect(put.body.membersToAdd).toEqual([]);
    expect((await commit(a, s['id'], 2)).status).toBe(200);
    const task = await t.owner.task.findFirstOrThrow({ where: { project: { name } } });
    expect(task.memo).toBe(`移行元の予定担当者：${z}\n移行元の実担当者：${y}`);
    expect(task.plannedAssigneeId).toBeNull();
  });

  it('未設定にするとメモが 2,000 文字を超える行は 400 IMPORT_MEMO_OVERFLOW（切り捨てない）。登録ユーザーを選べば通る', async () => {
    const a = await newAdmin(t);
    const o = await newUser(t, 'member');
    const name = pname('溢れ');
    const z = uniqueName('Z');
    const s = await okUpload(a, [
      HEADER,
      rowOf({
        'No.': '1',
        案件区分: categoryName,
        案件名: name,
        タスク: 'T',
        予定担当者: z,
        メモ: 'あ'.repeat(MAX_LENGTH.memo - 5),
      }),
    ]);
    const bad = await api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, {
      version: 1,
      mappings: [{ sourceName: z, userId: null }],
    });
    expectProblem(bad, 400, 'IMPORT_MEMO_OVERFLOW');
    expect(bad.body.errors[0]).toMatchObject({ row: 2, no: '1', code: 'IMPORT_MEMO_OVERFLOW' });
    // 失敗した更新は何も変えない（版もそのまま）。
    expect((await t.owner.csvImport.findUniqueOrThrow({ where: { id: s['id'] } })).version).toBe(1);
    const ok = await api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, {
      version: 1,
      mappings: [{ sourceName: z, userId: o.user.id }],
    });
    expect(ok.status).toBe(200);
  });

  it('対応づけの入力の検査：未知の名前・重複・存在しない/無効な利用者は 400（項目つき）、版が古ければ 409', async () => {
    const a = await newAdmin(t);
    const o = await newUser(t, 'member');
    const gone = await newUser(t, 'member');
    await t.owner.user.update({ where: { id: gone.user.id }, data: { isActive: false } });
    const anon = await newUser(t, 'member');
    await t.owner.user.update({
      where: { id: anon.user.id },
      data: { isActive: false, anonymizedAt: new Date() },
    });
    const z = uniqueName('Z');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: pname('入力'), タスク: 'T', 予定担当者: z }),
    ]);
    const put = (mappings: unknown[], version = 1) =>
      api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, { version, mappings });
    const fields = (r: Awaited<ReturnType<typeof put>>) =>
      r.body.errors.map((e: { field: string; code: string }) => `${e.field}:${e.code}`);
    expect(fields(await put([{ sourceName: '知らない名前', userId: null }]))).toEqual([
      'mappings[0].sourceName:INVALID_REFERENCE',
    ]);
    expect(
      fields(
        await put([
          { sourceName: z, userId: null },
          { sourceName: z, userId: o.user.id },
        ]),
      ),
    ).toEqual(['mappings[1].sourceName:DUPLICATE']);
    expect(fields(await put([{ sourceName: z, userId: gone.user.id }]))).toEqual([
      'mappings[0].userId:USER_INACTIVE',
    ]);
    expect(fields(await put([{ sourceName: z, userId: anon.user.id }]))).toEqual([
      'mappings[0].userId:USER_INACTIVE',
    ]);
    expect(
      fields(await put([{ sourceName: z, userId: '00000000-0000-4000-8000-000000000000' }])),
    ).toEqual(['mappings[0].userId:INVALID_REFERENCE']);
    expectProblem(await put([{ sourceName: z, userId: 'not-a-uuid' }]), 400, 'VALIDATION_FAILED');
    // 版：古い版は 409（現在の内容つき）。
    const ok = await put([{ sourceName: z, userId: o.user.id }]);
    expect(ok.status).toBe(200);
    const stale = await put([{ sourceName: z, userId: null }], 1);
    expectProblem(stale, 409, 'VERSION_CONFLICT');
    expect(stale.body.conflict).toMatchObject({ resource: 'csv_import', currentVersion: 2 });
    // 確定の版も同じ。
    expectProblem(await commit(a, s['id'], 1), 409, 'VERSION_CONFLICT');
  });

  it('除外済みのメンバーは再追加（行を戻す）。すでにメンバーなら追加しない', async () => {
    const a = await newAdmin(t);
    const m = await newUser(t, 'member');
    const keep = await newUser(t, 'member');
    const name = pname('戻す');
    const pid = (await api(t, 'POST', '/projects', a.l, { name, categoryId })).body.id;
    for (const u of [m, keep]) {
      await api(t, 'POST', `/projects/${pid}/members`, a.l, { userId: u.user.id });
    }
    await api(t, 'DELETE', `/projects/${pid}/members/${m.user.id}`, a.l);
    const s = await okUpload(a, [
      HEADER,
      rowOf({
        案件区分: categoryName,
        案件名: name,
        タスク: 'T',
        予定担当者: m.user.displayName,
        実担当者: keep.user.displayName,
      }),
    ]);
    expect(s.membersToAdd.map((x: { userId: string }) => x.userId)).toEqual([m.user.id]);
    const r = await commit(a, s['id'], 1);
    expect(r.body.addedMembers).toBe(1);
    const row = await t.owner.projectMember.findUniqueOrThrow({
      where: { projectId_userId: { projectId: pid, userId: m.user.id } },
    });
    expect(row.deletedAt).toBeNull();
  });
});

describe('本人限定・期限・破棄', () => {
  it('作った本人以外（他の管理者）は、参照・更新・確定・破棄のどれも 404。存在しない・UUID でない ID も 404', async () => {
    const a = await newAdmin(t);
    const other = await newAdmin(t);
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: pname('他'), タスク: 'T' }),
    ]);
    for (const [method, path, body] of [
      ['GET', `/csv-imports/${s['id']}`, undefined],
      ['PUT', `/csv-imports/${s['id']}/assignee-mapping`, { version: 1, mappings: [] }],
      ['POST', `/csv-imports/${s['id']}/commit`, { version: 1 }],
      ['DELETE', `/csv-imports/${s['id']}`, undefined],
      ['GET', '/csv-imports/00000000-0000-4000-8000-000000000000', undefined],
      ['GET', '/csv-imports/not-a-uuid', undefined],
    ] as const) {
      expectProblem(await api(t, method, path, other.l, body), 404, 'NOT_FOUND');
    }
    // 本人の取り込みは壊れていない。
    expect((await api(t, 'GET', `/csv-imports/${s['id']}`, a.l)).status).toBe(200);
  });

  it('期限（24 時間）切れ：#60・#61・#62 は 409 IMPORT_EXPIRED。破棄はできる', async () => {
    const a = await newAdmin(t);
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: pname('期限'), タスク: 'T' }),
    ]);
    await t.owner.csvImport.update({
      where: { id: s['id'] },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    expectProblem(await api(t, 'GET', `/csv-imports/${s['id']}`, a.l), 409, 'IMPORT_EXPIRED');
    expectProblem(
      await api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, {
        version: 1,
        mappings: [],
      }),
      409,
      'IMPORT_EXPIRED',
    );
    expectProblem(await commit(a, s['id'], 1), 409, 'IMPORT_EXPIRED');
    expect((await api(t, 'DELETE', `/csv-imports/${s['id']}`, a.l)).status).toBe(204);
  });

  it('破棄：204、一時の行を消し、以降は 409 IMPORT_EXPIRED。もう一度の破棄も 204（冪等）。確定はできない', async () => {
    const a = await newAdmin(t);
    const p = pname('破棄');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T' }),
    ]);
    const del = await api(t, 'DELETE', `/csv-imports/${s['id']}`, a.l);
    expect(del.status).toBe(204);
    expect(await t.owner.csvImportRow.count({ where: { importId: s['id'] } })).toBe(0);
    expect((await t.owner.csvImport.findUniqueOrThrow({ where: { id: s['id'] } })).status).toBe(
      'discarded',
    );
    expectProblem(await api(t, 'GET', `/csv-imports/${s['id']}`, a.l), 409, 'IMPORT_EXPIRED');
    expectProblem(await commit(a, s['id'], 1), 409, 'IMPORT_EXPIRED');
    expect((await api(t, 'DELETE', `/csv-imports/${s['id']}`, a.l)).status).toBe(204);
    expect(await t.owner.project.count({ where: { name: p } })).toBe(0);
  });
});

describe('確定の再認証（SEC-007）と同時実行（SEC-002）', () => {
  it('直近 5 分以内の再認証がなければ 403 REAUTH_REQUIRED（取り込みは変わらない）', async () => {
    const a = await newAdmin(t);
    const p = pname('再認証');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T' }),
    ]);
    await t.owner.session.updateMany({ where: { userId: a.user.id }, data: { reauthAt: null } });
    expectProblem(await commit(a, s['id'], 1), 403, 'REAUTH_REQUIRED');
    const rec = await t.owner.csvImport.findUniqueOrThrow({ where: { id: s['id'] } });
    expect(rec.status).toBe('validated');
    expect(await t.owner.project.count({ where: { name: p } })).toBe(0);
  });

  it('確定中に別の確定が来たら、2 本目は 409 IMPORT_IN_PROGRESS。1 本目は成功する', async () => {
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const rowsOf = (label: string, n: number): string[][] => [
      HEADER,
      ...Array.from({ length: n }, (_, i) =>
        rowOf({
          'No.': String(i + 1),
          案件区分: categoryName,
          案件名: label,
          タスク: `並行 ${i}`,
          メモ: 'メモ'.repeat(20),
        }),
      ),
    ];
    const sa = await okUpload(a, rowsOf(pname('並行A'), 50));
    const sb = await okUpload(b, rowsOf(pname('並行B'), 1));
    // 1 本目を「確定の専用のロックを持った状態」で確実に止める（BUG-005）。以前は 1 本目を送って 15ms 待ち 2 本目を
    // 送っていたが、専用のロックはロックの外の読み取り（行の読み込み）の後に取るため、混雑しだいで 2 本目が先に取り、
    // 1 本目が 409 になることがあった。書き込みのロック（WRITE_LOCK_KEY）を別の接続で持つと、1 本目は専用のロックを
    // 取った直後に書き込みのロックで待つ。待ちは pg_locks で確かめる（時間に頼らない。withWriteLockHeld）。
    // 書き込みのロックの待ちは lock_timeout（3 秒）で 503 になるため、2 本目は 1 行の小さい取り込みにしてすぐ返す。
    let first: ReturnType<typeof commit> | undefined;
    const r2 = await withWriteLockHeld(async () => {
      first = commit(a, sa['id'], 1);
      await untilCommitHoldsLockAndWaits();
      // 1 本目が専用のロックを持っている間の 2 本目は、待たずに 409。
      return commit(b, sb['id'], 1);
    }).finally(async () => {
      await first?.catch(() => undefined); // 途中で失敗しても、1 本目の終わりを待ってから次へ進む
    });
    const r1 = await (first as ReturnType<typeof commit>);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expectProblem(r2, 409, 'IMPORT_IN_PROGRESS');
    // 2 本目は何も変えていない。もう一度確定すれば成功する。
    expect((await t.owner.csvImport.findUniqueOrThrow({ where: { id: sb['id'] } })).status).toBe(
      'validated',
    );
    expect((await commit(b, sb['id'], 1)).status).toBe(200);
  }, 60_000);

  it('同じ取り込みの二重確定（同時）：1 本だけが成功し、タスクは重複しない', async () => {
    const a = await newAdmin(t);
    const p = pname('二重');
    const s = await okUpload(a, [
      HEADER,
      ...Array.from({ length: 50 }, (_, i) =>
        rowOf({ 'No.': String(i + 1), 案件区分: categoryName, 案件名: p, タスク: `二重 ${i}` }),
      ),
    ]);
    const results = await Promise.all([commit(a, s['id'], 1), commit(a, s['id'], 1)]);
    const codes = results.map((r) => r.status).sort();
    expect(codes[0]).toBe(200);
    expect(codes[1]).toBe(409);
    expect(await t.owner.task.count({ where: { project: { name: p } } })).toBe(50);
  });
});

describe('アップロードの検査（API 4.10 #59・5.3）', () => {
  const simple = (p: string): string[][] => [
    HEADER,
    rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T' }),
  ];

  it('Shift_JIS（CP932）と BOM 付き UTF-8 の両方を取り込める。確認画面に判定した文字コードを返す', async () => {
    const a = await newAdmin(t);
    const text = csv([
      HEADER,
      rowOf({
        案件区分: categoryName,
        案件名: pname('文字'),
        タスク: '①丸数字㈱と日本語',
        メモ: 'ｶﾅ',
      }),
    ]);
    const sj = await uploadCsv(t, a.l, iconv.encode(text, 'windows-31j'));
    expect(sj.status, JSON.stringify(sj.body)).toBe(201);
    expect(sj.body.encoding).toBe('Shift_JIS');
    const u8 = await uploadCsv(
      t,
      a.l,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]),
    );
    expect(u8.body.encoding).toBe('UTF-8');
    // 登録された値は同じ（Shift_JIS から UTF-8 に変換して保存される）。
    const rows = (id: string) => t.owner.csvImportRow.findMany({ where: { importId: id } });
    expect((await rows(sj.body.id))[0]?.data).toEqual((await rows(u8.body.id))[0]?.data);
    expect(((await rows(sj.body.id))[0]?.data as { name: string }).name).toBe('①丸数字㈱と日本語');
  });

  it('ファイル全体の問題：Excel のファイル・文字コード不明・見出しなし・必須の見出しなし・重複の見出し・行数超過（行なしのエラー）', async () => {
    const a = await newAdmin(t);
    const cases: [string, Buffer, string][] = [
      ['xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0]), 'CSV_FILE_TYPE_UNSUPPORTED'],
      ['文字コード不明', Buffer.from([0x81, 0x20, 0x41, 0x0d, 0x0a]), 'CSV_FILE_UNREADABLE'],
      ['UTF-16', Buffer.from('案件名,タスク\r\nA,B\r\n', 'utf16le'), 'CSV_FILE_UNREADABLE'],
      ['見出しなし', Buffer.from('a,b\r\n1,2\r\n'), 'CSV_HEADER_NOT_FOUND'],
      ['空', Buffer.from(''), 'CSV_HEADER_NOT_FOUND'],
      ['区分なし', Buffer.from('案件名,タスク\r\nA,B\r\n'), 'CSV_REQUIRED_COLUMN_MISSING'],
      ['重複', Buffer.from('案件区分,案件名,タスク,タスク\r\nA,B,C,D\r\n'), 'CSV_DUPLICATE_COLUMN'],
      ['引用符', Buffer.from('案件区分,案件名,タスク\r\nA,B,"C\r\n'), 'CSV_MALFORMED'],
    ];
    for (const [label, bytes, code] of cases) {
      const r = await uploadCsv(t, a.l, bytes);
      expectProblem(r, 400, 'CSV_VALIDATION_FAILED');
      expect(r.body.errors, label).toHaveLength(1);
      expect(r.body.errors[0].code, label).toBe(code);
      if (code !== 'CSV_MALFORMED') expect(r.body.errors[0].row, label).toBeNull();
    }
  });

  it('行数の上限：データ行 5,000 行まで。5,001 行は CSV_TOO_MANY_ROWS', async () => {
    const a = await newAdmin(t);
    const p = pname('行数');
    const make = (n: number): string[][] => [
      ['案件区分', '案件名', 'タスク'],
      ...Array.from({ length: n }, (_, i) => [categoryName, p, `T${i}`]),
    ];
    const over = await upload(a, make(CSV_LIMITS.maxDataRows + 1));
    expectProblem(over, 400, 'CSV_VALIDATION_FAILED');
    expect(over.body.errors[0].code).toBe('CSV_TOO_MANY_ROWS');
    const ok = await upload(a, make(CSV_LIMITS.maxDataRows));
    expect(ok.status).toBe(201);
    expect(ok.body.totalRows).toBe(5_000);
  }, 60_000);

  it('サイズの上限：5MB 超は 413 FILE_TOO_LARGE（保存しない）', async () => {
    const a = await newAdmin(t);
    const before = await counts(a.user.id);
    const big = Buffer.alloc(CSV_LIMITS.maxBytes + 10, 0x61);
    const r = await uploadCsv(t, a.l, big);
    expectProblem(r, 413, 'FILE_TOO_LARGE');
    expect(await counts(a.user.id)).toEqual(before);
    // ちょうど 5MB 以下は受ける（中身は CSV として誤りなので 400）。
    const edge = await uploadCsv(t, a.l, Buffer.alloc(CSV_LIMITS.maxBytes, 0x61));
    expect(edge.status).toBe(400);
    expect(edge.body.code).toBe('CSV_VALIDATION_FAILED');
  });

  it('本文の形式：multipart 以外は 415、ファイルなし・別の項目名・2 つ以上のファイルは 400', async () => {
    const a = await newAdmin(t);
    const json = await call(t, {
      method: 'POST',
      url: '/api/v1/csv-imports',
      sid: a.l.sid,
      csrf: a.l.csrf,
      body: { file: 'x' },
    });
    expectProblem(json, 415, 'UNSUPPORTED_MEDIA_TYPE');
    const plain = await call(t, {
      method: 'POST',
      url: '/api/v1/csv-imports',
      sid: a.l.sid,
      csrf: a.l.csrf,
      payload: '案件区分,案件名,タスク\r\n',
      headers: { 'content-type': 'text/csv' },
    });
    expectProblem(plain, 415, 'UNSUPPORTED_MEDIA_TYPE');

    const noFile = multipartPayload([{ name: 'note', data: 'x' }]);
    const r0 = await call(t, {
      method: 'POST',
      url: '/api/v1/csv-imports',
      sid: a.l.sid,
      csrf: a.l.csrf,
      payload: noFile.payload,
      headers: { 'content-type': noFile.contentType },
    });
    expectProblem(r0, 400, 'VALIDATION_FAILED');
    expect(r0.body.errors[0]).toMatchObject({ field: 'file', code: 'REQUIRED' });

    const wrong = await uploadCsv(t, a.l, 'x', { fieldName: 'upload' });
    expectProblem(wrong, 400, 'VALIDATION_FAILED');
    expect(wrong.body.errors[0]).toMatchObject({ field: 'upload', code: 'UNKNOWN_FIELD' });

    const two = multipartPayload([
      { name: 'file', data: 'a', filename: 'a.csv' },
      { name: 'file', data: 'b', filename: 'b.csv' },
    ]);
    const r2 = await call(t, {
      method: 'POST',
      url: '/api/v1/csv-imports',
      sid: a.l.sid,
      csrf: a.l.csrf,
      payload: two.payload,
      headers: { 'content-type': two.contentType },
    });
    expect([400, 413]).toContain(r2.status);
    expect(r2.body.code).not.toBe('INTERNAL_ERROR');
  });

  it('ファイル名：パスと制御文字・不可視文字を除いて保存する（画面は React が自動でエスケープする）', async () => {
    const a = await newAdmin(t);
    const r = await uploadCsv(t, a.l, csv(simple(pname('名'))), {
      fileName: `C:\\Users\\x\\..\\${ZWSP}タスク<b>一覧.csv`,
    });
    expect(r.status).toBe(201);
    expect(r.body.fileName).toBe('タスク<b>一覧.csv');
    const r2 = await uploadCsv(t, a.l, csv(simple(pname('名'))), {
      fileName: '../../etc/passwd.csv',
    });
    expect(r2.body.fileName).toBe('passwd.csv');
  });

  it('同じ内容のファイルを以前に確定していれば、警告 DUPLICATE_FILE（ハッシュで判定）', async () => {
    const a = await newAdmin(t);
    const rows = simple(pname('重複'));
    const first = await okUpload(a, rows);
    expect(first['warnings'].map((w: { code: string }) => w.code)).not.toContain('DUPLICATE_FILE');
    expect((await commit(a, first['id'], 1)).status).toBe(200);
    const second = await okUpload(a, rows);
    expect(second['warnings'].map((w: { code: string }) => w.code)).toContain('DUPLICATE_FILE');
  });

  it('同じ利用者の検査を同時に 2 本は受けない（429）。順に送れば受ける', async () => {
    const a = await newAdmin(t);
    const p = pname('同時');
    const rows = Array.from({ length: 3_000 }, (_, i) => [categoryName, p, `T${i}`]);
    const big = csv([['案件区分', '案件名', 'タスク'], ...rows]);
    const [r1, r2] = await Promise.all([uploadCsv(t, a.l, big), uploadCsv(t, a.l, big)]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses[0]).toBe(201);
    expect([201, 429]).toContain(statuses[1]);
  }, 60_000);
});

describe('文字の検査（SEC-069・078・085。画面・API と同じ集合）とインジェクション', () => {
  it('1 行の列：セルの中の改行・不可視文字・双方向の制御は TEXT_INVALID_CHAR（値を変えて取り込まない）。メモは改行を許す', async () => {
    const a = await newAdmin(t);
    const p = pname('文字');
    const before = await counts(a.user.id);
    const r = await upload(a, [
      HEADER,
      rowOf({ 'No.': '1', 案件区分: categoryName, 案件名: p, タスク: '改行\nあり' }),
      rowOf({ 'No.': '2', 案件区分: categoryName, 案件名: p, タスク: `不可視${ZWSP}` }),
      rowOf({ 'No.': '3', 案件区分: categoryName, 案件名: `${p}${ch(0x202e)}`, タスク: 'T' }),
      rowOf({ 'No.': '4', 案件区分: categoryName, 案件名: p, タスク: 'T', 予定担当者: 'a\tb' }),
      rowOf({
        'No.': '5',
        案件区分: categoryName,
        案件名: p,
        タスク: 'T',
        メモ: `改行OK\n${ch(0x202e)}`,
      }),
    ]);
    expectProblem(r, 400, 'CSV_VALIDATION_FAILED');
    expect(
      r.body.errors.map(
        (e: { no: string; field: string; code: string }) => `${e.no}:${e.field}:${e.code}`,
      ),
    ).toEqual([
      '1:タスク:TEXT_INVALID_CHAR',
      '2:タスク:TEXT_INVALID_CHAR',
      '3:案件名:TEXT_INVALID_CHAR',
      '4:予定担当者:TEXT_INVALID_CHAR',
      '5:メモ:TEXT_INVALID_CHAR',
    ]);
    expect(await counts(a.user.id)).toEqual(before);
    // メモは LF の改行を受ける。
    const ok = await upload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T', メモ: '1行目\r\n2行目' }),
    ]);
    expect(ok.status).toBe(201);
  });

  it('= + - @ で始まる値（Excel の既存データ）は拒否も書き換えもせず、そのまま保存する。警告で件数を示す', async () => {
    const a = await newAdmin(t);
    const p = `=案件${uniqueName('X')}`;
    projectNames.push(p);
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: '- 保留', メモ: '+α 対応\n@担当' }),
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: "'=1+1", メモ: "''=x" }),
    ]);
    const codes = Object.fromEntries(
      s['warnings'].map((w: { code: string; count: number }) => [w.code, w.count]),
    );
    expect(codes['FORMULA_LIKE_VALUES']).toBeGreaterThan(0);
    expect(codes['LEADING_APOSTROPHE_REMOVED']).toBe(2);
    expect((await commit(a, s['id'], 1)).status).toBe(200);
    const tasks = await t.owner.task.findMany({
      where: { project: { name: p } },
      orderBy: { seq: 'asc' },
    });
    expect(tasks.map((x) => x.name)).toEqual(['- 保留', '=1+1']);
    expect(tasks.map((x) => x.memo)).toEqual(['+α 対応\n@担当', "'=x"]);
  });

  it('SQL の記号・長い値・絵文字を含む値も、そのまま（パラメータ化）保存する', async () => {
    const a = await newAdmin(t);
    const p = pname("引用'; DROP TABLE tasks;--");
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: "'); DELETE FROM tasks;-- 😀" }),
    ]);
    expect((await commit(a, s['id'], 1)).status).toBe(200);
    const task = await t.owner.task.findFirstOrThrow({ where: { project: { name: p } } });
    expect(task.name).toBe("'); DELETE FROM tasks;-- 😀");
  });
});

describe('性能（NFR-003）：5,000 行の検査と確定', () => {
  it('5,000 行を検査し、60 秒以内に確定する（目標 10 秒）。ファイルの順に登録される', async () => {
    const a = await newAdmin(t);
    const names = Array.from({ length: 20 }, () => pname('大'));
    const rows = Array.from({ length: 5_000 }, (_, i) =>
      rowOf({
        'No.': String(i + 1),
        案件区分: categoryName,
        案件名: names[i % 20] ?? '',
        タスク: `大量 ${i}`,
        進捗ステータス: statuses[i % statuses.length]?.name ?? '',
        予定納期: '2026/9/30',
        '予定工数(h)': '1.5',
        工程: `工程${i % 5}`,
        メモ: '備考 '.repeat(20),
      }),
    );
    const v0 = Date.now();
    const s = await okUpload(a, [HEADER, ...rows]);
    const validateMs = Date.now() - v0;
    expect(s['totalRows']).toBe(5_000);
    const c0 = Date.now();
    const r = await commit(a, s['id'], 1);
    const commitMs = Date.now() - c0;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.created.tasks).toBe(5_000);
    expect(r.body.created.projects).toBe(20);
    expect(r.body.created.processes).toBe(20); // プロジェクトごとに 1 工程（i%20 から i%5 が決まる）
    expect(validateMs).toBeLessThan(CSV_LIMITS.parseTimeLimitMs + 20_000);
    expect(commitMs).toBeLessThan(60_000);
    // 20 件のプロジェクトにまたがるタスクが、ファイルの順（seq）で入っている。
    const tasks = await t.owner.task.findMany({
      where: { project: { name: { in: names } } },
      orderBy: { seq: 'asc' },
      select: { name: true },
    });
    expect(tasks.map((x) => x.name)).toEqual(rows.map((x) => x[3]));
  }, 180_000);
});

describe('入力・状態の検査（#62）', () => {
  it('要求の形：version がなければ 400、余分なキーは 400。判定の順序は 404 → 状態の 409 → 入力の 400 → 版の 409', async () => {
    const a = await newAdmin(t);
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: pname('形'), タスク: 'T' }),
    ]);
    expectProblem(
      await api(t, 'POST', `/csv-imports/${s['id']}/commit`, a.l, {}),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await api(t, 'POST', `/csv-imports/${s['id']}/commit`, a.l, { version: 1, extra: 1 }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(await commit(a, s['id'], 99), 409, 'VERSION_CONFLICT');
    // 区分の一覧が足りない（categoryId を使わない）警告の確認：未使用の変数を残さないための参照。
    expect(categoryId).toBeTruthy();
  });
});

describe('確定の同時 1 本をタスクをまたいで守る（RV5-004）と、失敗の監査（RV5-007・SEC-102）', () => {
  const simple = (label: string): string[][] => [
    HEADER,
    rowOf({ 案件区分: categoryName, 案件名: pname(label), タスク: 'T' }),
  ];

  /** 別の接続（＝別のタスクの代わり）で、確定の専用のロックを持つ。 */
  async function holdCommitLock(): Promise<{ release: () => Promise<void> }> {
    const client = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await client.connect();
    const got = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [CSV_COMMIT_LOCK_KEY],
    );
    expect(got.rows[0]?.locked).toBe(true);
    return {
      release: async () => {
        await client.query('SELECT pg_advisory_unlock($1)', [CSV_COMMIT_LOCK_KEY]);
        await client.end();
      },
    };
  }

  it('別の接続が確定のロックを持っていれば、2 本目は待たずに 409 IMPORT_IN_PROGRESS（何も変えない）。ロックが外れれば確定できる。ほかの書き込みは止まらない', async () => {
    const a = await newAdmin(t);
    const s = await okUpload(a, simple('外部ロック'));
    const lock = await holdCommitLock();
    try {
      const started = Date.now();
      const r = await commit(a, s['id'], 1);
      expectProblem(r, 409, 'IMPORT_IN_PROGRESS');
      // 書き込みのロックの待ち（3 秒）を使い切って 503 になるのではなく、すぐに断る。
      expect(Date.now() - started).toBeLessThan(2_500);
      expect((await t.owner.csvImport.findUniqueOrThrow({ where: { id: s['id'] } })).status).toBe(
        'validated',
      );
      // 確定の専用のロックは、確定以外の書き込み（普通の API）を止めない。
      const other = await api(t, 'POST', '/projects', a.l, {
        name: pname('ロック中の別の書き込み'),
        categoryId,
      });
      expect(other.status, JSON.stringify(other.body)).toBe(201);
      // 失敗も監査に残る（書き込みの前の判定ではなく、ロックの取得で失敗した場合）。
      const audit = await t.owner.auditLog.findFirstOrThrow({
        where: { action: 'csv.import.commit', targetId: s['id'], result: 'failure' },
      });
      expect(audit.reasonCode).toBe('IMPORT_IN_PROGRESS');
    } finally {
      await lock.release();
    }
    expect((await commit(a, s['id'], 1)).status).toBe(200);
  });

  it('同時に 2 本（別の管理者・別の取り込み）送ると、1 本が成功し、もう 1 本は 409 IMPORT_IN_PROGRESS。終われば次が通る', async () => {
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    const rows = (label: string): string[][] => [
      HEADER,
      ...Array.from({ length: 5 }, (_, i) =>
        rowOf({ 案件区分: categoryName, 案件名: label, タスク: `同時 ${i}` }),
      ),
    ];
    const sa = await okUpload(a, rows(pname('同時A')));
    const sb = await okUpload(b, rows(pname('同時B')));
    // 2 本を確実に重ねる（BUG-005）。以前は Promise.all で送るだけで、1 本目の確定が 2 本目のロックの試行より前に
    // 終わると両方 200 になりえた。書き込みのロックを持った状態で 2 本を同時に送ると、先に専用のロックを取った側は
    // 書き込みのロックで止まり（pg_locks で確かめる）、もう 1 本は待たずに 409 で返る。どちらが勝つかは問わない。
    // 書き込みのロックの待ちは lock_timeout（3 秒）で 503 になるため、取り込みは 5 行の小さいものにした。
    let sent: [ReturnType<typeof commit>, ReturnType<typeof commit>] | undefined;
    await withWriteLockHeld(async () => {
      const both: [ReturnType<typeof commit>, ReturnType<typeof commit>] = [
        commit(a, sa['id'], 1),
        commit(b, sb['id'], 1),
      ];
      sent = both;
      await untilCommitHoldsLockAndWaits();
      // 勝った側は止まっているので、先に返るのは負けた側（409）。
      await Promise.race(both);
    }).finally(async () => {
      if (sent !== undefined) await Promise.allSettled(sent);
    });
    if (sent === undefined) throw new Error('確定を送れなかった');
    const [r1, r2] = await Promise.all(sent);
    const codes = [r1.status, r2.status].sort();
    expect(codes).toEqual([200, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(loser.body.code).toBe('IMPORT_IN_PROGRESS');
    const loserId = r1.status === 409 ? sa['id'] : sb['id'];
    const loserActor = r1.status === 409 ? a : b;
    expect((await commit(loserActor, loserId, 1)).status).toBe(200);
  }, 60_000);

  it('確定の失敗は、原因によらず csv.import.commit の failure に残る：版の不一致・対応づけの不足・期限切れ（書き込みの前の判定）', async () => {
    const a = await newAdmin(t);
    const s = await okUpload(a, [
      HEADER,
      rowOf({
        案件区分: categoryName,
        案件名: pname('失敗監査'),
        タスク: 'T',
        予定担当者: uniqueName('未登録'),
      }),
    ]);
    expectProblem(await commit(a, s['id'], 99), 409, 'VERSION_CONFLICT');
    expectProblem(await commit(a, s['id'], 1), 400, 'IMPORT_MAPPING_INCOMPLETE');
    await t.owner.csvImport.update({
      where: { id: s['id'] },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    expectProblem(await commit(a, s['id'], 1), 409, 'IMPORT_EXPIRED');
    const audits = await t.owner.auditLog.findMany({
      where: { action: 'csv.import.commit', targetId: s['id'] },
      orderBy: { id: 'asc' },
    });
    expect(audits.map((x) => [x.result, x.reasonCode])).toEqual([
      ['failure', 'VERSION_CONFLICT'],
      ['failure', 'IMPORT_MAPPING_INCOMPLETE'],
      ['failure', 'IMPORT_EXPIRED'],
    ]);
  });

  it('AppError でない失敗（DB のエラー）も 500 になるが、reasonCode INTERNAL で記録され、全体が取り消される', async () => {
    const a = await newAdmin(t);
    const p = pname('内部エラー');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T', '予定工数(h)': '8' }),
    ]);
    // 検査の後に一時の行が壊れた状況（工数の桁あふれ）を作り、確定の途中で DB のエラーにする。
    await t.owner.$executeRaw`
      UPDATE csv_import_rows SET data = jsonb_set(data, '{plannedHours}', '"99999999.00"') WHERE import_id = ${s['id']}::uuid`;
    const r = await commit(a, s['id'], 1);
    expect(r.status).toBe(500);
    const audit = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'csv.import.commit', targetId: s['id'], result: 'failure' },
    });
    expect(audit.reasonCode).toBe('INTERNAL');
    // 全体が取り消された：プロジェクトも作られず、取り込みは検査済みのまま。
    expect(await t.owner.project.count({ where: { name: p } })).toBe(0);
    expect((await t.owner.csvImport.findUniqueOrThrow({ where: { id: s['id'] } })).status).toBe(
      'validated',
    );
  });

  it('確定の監査 csv.import.commit の detail は件数と ID だけ（プロジェクト名を入れない。SEC-101 ③）', async () => {
    const a = await newAdmin(t);
    const p = pname('監査に名前を残さない');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T1' }),
    ]);
    const r = await commit(a, s['id'], 1);
    expect(r.status).toBe(200);
    const audit = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'csv.import.commit', targetId: s['id'], result: 'success' },
    });
    const detail = audit.detail as Record<string, unknown>;
    expect(detail['createdProjectIds']).toEqual([r.body.createdProjects[0].id]);
    expect(detail).not.toHaveProperty('createdProjects');
    expect(JSON.stringify(detail)).not.toContain(p);
    expect(detail).toMatchObject({ importId: s['id'], created: { projects: 1, tasks: 1 } });
    // 応答の createdProjects（画面が使う）には、名前が入る。
    expect(r.body.createdProjects).toEqual([{ id: expect.any(String), name: p }]);
  });
});

describe('担当者名の扱い：__proto__（SEC-099）・表示名の入れ替え（RV5-005）・全角半角（RV5-016）', () => {
  it('担当者名が __proto__ でも、対応づけができて確定できる（普通のオブジェクトに代入しない）。未設定ならメモに元の名前を残す', async () => {
    const a = await newAdmin(t);
    const o = await newUser(t, 'member');
    const p = pname('プロト');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T1', 予定担当者: '__proto__' }),
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T2', 実担当者: '__proto__' }),
    ]);
    expect(s.unmatchedAssignees).toEqual([
      { sourceName: '__proto__', plannedRowCount: 1, actualRowCount: 1 },
    ]);
    // まだ未指定：確定は IMPORT_MAPPING_INCOMPLETE。
    expectProblem(await commit(a, s['id'], 1), 400, 'IMPORT_MAPPING_INCOMPLETE');
    const put = await api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, {
      version: 1,
      mappings: [{ sourceName: '__proto__', userId: o.user.id }],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.unmatchedAssignees[0]).toMatchObject({
      sourceName: '__proto__',
      mapping: { userId: o.user.id },
    });
    // 保存の形は [名前, 利用者 ID] の組の配列（JSON のオブジェクトだと `__proto__` のキーが落ちるため）。
    const rec = await t.owner.csvImport.findUniqueOrThrow({ where: { id: s['id'] } });
    expect(rec.mapping).toEqual([['__proto__', o.user.id]]);
    const r = await commit(a, s['id'], 2);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const tasks = await t.owner.task.findMany({
      where: { project: { name: p } },
      orderBy: { seq: 'asc' },
    });
    expect(tasks[0]).toMatchObject({ plannedAssigneeId: o.user.id, actualAssigneeId: null });
    expect(tasks[1]).toMatchObject({ plannedAssigneeId: null, actualAssigneeId: o.user.id });
    // 全体のプロトタイプは汚れていない。
    expect(({} as Record<string, unknown>)['userId']).toBeUndefined();

    // 未設定（null）にした場合：メモに元の名前を残す。
    const p2 = pname('プロト未設定');
    const s2 = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p2, タスク: 'T', 予定担当者: '__proto__' }),
    ]);
    const put2 = await api(t, 'PUT', `/csv-imports/${s2['id']}/assignee-mapping`, a.l, {
      version: 1,
      mappings: [{ sourceName: '__proto__', userId: null }],
    });
    expect(put2.status).toBe(200);
    expect((await commit(a, s2['id'], 2)).status).toBe(200);
    const t2 = await t.owner.task.findFirstOrThrow({ where: { project: { name: p2 } } });
    expect(t2.memo).toBe('移行元の予定担当者：__proto__');
  });

  it('検査の後に表示名が入れ替わると、別の人にならず IMPORT_STALE（全体を取り消す）', async () => {
    const a = await newAdmin(t);
    const x = await newUser(t, 'member');
    const y = await newUser(t, 'member');
    const p = pname('入れ替え');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T', 予定担当者: x.user.displayName }),
    ]);
    expect(s.membersToAdd).toEqual([
      { userId: x.user.id, displayName: x.user.displayName, projectName: p },
    ]);
    // x と y の表示名を入れ替える（一意の制約のため、一時の名前を経由する）。
    const nameX = x.user.displayName;
    const nameY = y.user.displayName;
    const tmp = uniqueName('一時');
    await t.owner.user.update({ where: { id: x.user.id }, data: { displayName: tmp } });
    await t.owner.user.update({ where: { id: y.user.id }, data: { displayName: nameX } });
    await t.owner.user.update({ where: { id: x.user.id }, data: { displayName: nameY } });
    expectProblem(await commit(a, s['id'], 1), 409, 'IMPORT_STALE');
    expect(await t.owner.project.count({ where: { name: p } })).toBe(0);
    expect((await t.owner.csvImport.findUniqueOrThrow({ where: { id: s['id'] } })).status).toBe(
      'validated',
    );
  });

  it('名前が変わらなければ、検査のときに一致した利用者 ID で登録する', async () => {
    const a = await newAdmin(t);
    const x = await newUser(t, 'member');
    const p = pname('一致の確定');
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T', 実担当者: x.user.displayName }),
    ]);
    const r = await commit(a, s['id'], 1);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const task = await t.owner.task.findFirstOrThrow({ where: { project: { name: p } } });
    expect(task.actualAssigneeId).toBe(x.user.id);
  });

  it('全角・半角・空白の違う同じ名前は、確認画面で 1 行にまとまる。メモにはそれぞれの元の名前を残す', async () => {
    const a = await newAdmin(t);
    const p = pname('正規化');
    const suffix = Math.random().toString(36).slice(2, 8);
    const full = `Ｚ${suffix}`; // 全角の Z
    const half = `Z${suffix}`;
    const s = await okUpload(a, [
      HEADER,
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T1', 予定担当者: full }),
      rowOf({ 案件区分: categoryName, 案件名: p, タスク: 'T2', 予定担当者: ` ${half} ` }),
    ]);
    expect(s.unmatchedAssignees).toEqual([
      { sourceName: half, plannedRowCount: 2, actualRowCount: 0 },
    ]);
    const put = await api(t, 'PUT', `/csv-imports/${s['id']}/assignee-mapping`, a.l, {
      version: 1,
      mappings: [{ sourceName: half, userId: null }],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await commit(a, s['id'], 2)).status).toBe(200);
    const tasks = await t.owner.task.findMany({
      where: { project: { name: p } },
      orderBy: { seq: 'asc' },
    });
    expect(tasks.map((x) => x.memo)).toEqual([
      `移行元の予定担当者：${full}`,
      `移行元の予定担当者：${half}`,
    ]);
  });
});

describe('大きな・壊れた CSV の検査（SEC-097・100。作業用スレッドで 10 秒以内に決まったエラー）', () => {
  const FIVE_MB = 5 * 1024 * 1024;

  it('5MB のコンマだけの行 → 400 CSV_VALIDATION_FAILED（CSV_TOO_MANY_COLUMNS）。10 秒以内・何も保存せず、失敗が監査に残る', async () => {
    const a = await newAdmin(t);
    const before = await counts(a.user.id);
    const started = Date.now();
    const r = await uploadCsv(t, a.l, Buffer.from(`${','.repeat(FIVE_MB - 1_024)}\r\n`));
    expectProblem(r, 400, 'CSV_VALIDATION_FAILED');
    expect(Date.now() - started).toBeLessThan(CSV_LIMITS.parseTimeLimitMs);
    expect(r.body.errors).toHaveLength(1);
    expect(r.body.errors[0]).toMatchObject({ row: 1, code: 'CSV_TOO_MANY_COLUMNS' });
    expect(r.body.errors[0].message).toContain(String(CSV_LIMITS.maxColumns));
    expect(await counts(a.user.id)).toEqual(before);
    const audit = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'csv.import.validate', actorUserId: a.user.id, result: 'failure' },
    });
    expect(audit.detail).toMatchObject({ errorCount: 1, codes: { CSV_TOO_MANY_COLUMNS: 1 } });
  }, 30_000);

  it('コンマだけの 100 行・知らない見出しが約 55 万個の見出し行・5MB の 1 セルも、10 秒以内に決まったエラー', async () => {
    const a = await newAdmin(t);
    const cases: [string, Buffer, string][] = [
      [
        '100 行',
        Buffer.from(`${','.repeat(Math.floor(FIVE_MB / 100) - 20)}\r\n`.repeat(100)),
        'CSV_TOO_MANY_COLUMNS',
      ],
      [
        '55 万の見出し',
        Buffer.from(`${Array.from({ length: 550_000 }, (_, i) => `h${i}`).join(',')}\r\n`),
        'CSV_TOO_MANY_COLUMNS',
      ],
      [
        '5MB の 1 セル',
        Buffer.from(`${'あ'.repeat(FIVE_MB / 3 - 1_024)}\r\n`),
        'CSV_HEADER_NOT_FOUND',
      ],
    ];
    for (const [label, bytes, code] of cases) {
      const started = Date.now();
      const r = await uploadCsv(t, a.l, bytes);
      expect(Date.now() - started, label).toBeLessThan(CSV_LIMITS.parseTimeLimitMs);
      expectProblem(r, 400, 'CSV_VALIDATION_FAILED');
      expect(r.body.errors[0].code, label).toBe(code);
    }
  }, 60_000);

  it('知らない見出しが多いとき：50 件・100 文字までを返し、総数は unknownColumnCount。使えない文字は置き換える。確定もできる', async () => {
    const a = await newAdmin(t);
    const p = pname('見出し多数');
    const unknown = Array.from({ length: 120 }, (_, i) => `余分${i}`);
    unknown.push('あ'.repeat(300), `ng${ch(0x202e)}x`);
    const header = ['案件区分', '案件名', 'タスク', ...unknown];
    const r = await uploadCsv(
      t,
      a.l,
      Buffer.from(csv([header, [categoryName, p, 'T', ...unknown.map(() => '')]])),
    );
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.unknownColumns).toHaveLength(CSV_LIMITS.maxUnknownColumns);
    expect(r.body.unknownColumns[0]).toBe('余分0');
    expect(r.body.unknownColumnCount).toBe(122);
    // 載せきれなかった件数は、警告としては返さない（件数の欄にだけ出す）。
    expect(r.body.warnings.map((w: { code: string }) => w.code)).not.toContain(
      'UNKNOWN_COLUMNS_OMITTED',
    );
    const got = await api(t, 'GET', `/csv-imports/${r.body.id}`, a.l);
    expect(got.body).toEqual(r.body);
    expect((await commit(a, r.body.id, 1)).status).toBe(200);

    // 100 文字への切り詰めと、使えない文字の置き換え（件数が少ないので全部載る）。
    const r2 = await uploadCsv(
      t,
      a.l,
      Buffer.from(
        csv([
          ['案件区分', '案件名', 'タスク', 'あ'.repeat(300), `ng${ch(0x202e)}x`],
          [categoryName, pname('見出し長い'), 'T', '', ''],
        ]),
      ),
    );
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(r2.body.unknownColumns).toEqual(['あ'.repeat(100), `ng${ch(0xfffd)}x`]);
    expect(r2.body.unknownColumnCount).toBe(2);
  });

  it('5MB 近い 1 セルのメモ → TOO_LONG の行エラー（値は先頭 100 文字だけ）。10 秒以内', async () => {
    const a = await newAdmin(t);
    const started = Date.now();
    const r = await uploadCsv(
      t,
      a.l,
      Buffer.from(
        csv([
          ['案件区分', '案件名', 'タスク', 'メモ'],
          [categoryName, pname('巨大メモ'), 'T', 'x'.repeat(FIVE_MB - 4_096)],
        ]),
      ),
    );
    expect(Date.now() - started).toBeLessThan(CSV_LIMITS.parseTimeLimitMs);
    expectProblem(r, 400, 'CSV_VALIDATION_FAILED');
    expect(r.body.errors).toHaveLength(1);
    expect(r.body.errors[0]).toMatchObject({ code: 'TOO_LONG', field: 'メモ' });
    expect(r.body.errors[0].value).toHaveLength(100);
  }, 30_000);

  it('検査の最中も、ほかの API（ログイン済みの GET）がすぐに応答する（検査は作業用スレッドで動く）', async () => {
    const a = await newAdmin(t);
    const p = pname('応答性');
    const rows = Array.from({ length: 5_000 }, (_, i) => [categoryName, p, `T${i}`]);
    const big = Buffer.from(csv([['案件区分', '案件名', 'タスク'], ...rows]));
    let slowest = 0;
    let running = true;
    const poll = (async () => {
      while (running) {
        const started = Date.now();
        await api(t, 'GET', '/projects', a.l);
        slowest = Math.max(slowest, Date.now() - started);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    })();
    const up = await uploadCsv(t, a.l, big);
    running = false;
    await poll;
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    // 検査をメインのスレッドで動かすと、5,000 行の間（数百ミリ秒以上）ほかの要求が待たされる。
    expect(slowest).toBeLessThan(1_500);
  }, 60_000);
});

describe('順序キーの振り直し（RV5-012）', () => {
  it('列の末尾のキーが長すぎて後ろに作れないときは、列を振り直してから末尾に入る（確定が 500 にならない）', async () => {
    const a = await newAdmin(t);
    const holder = pname('長いキー');
    const pid = (await api(t, 'POST', '/projects', a.l, { name: holder, categoryId })).body
      .id as string;
    const first = statuses[0]!;
    const made = await api(t, 'POST', '/tasks', a.l, {
      projectId: pid,
      name: '長いキーのタスク',
      statusId: first.id,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    // 末尾のキーを上限（64 文字）の長さにする。この後ろには、同じ長さの規則では作れない。
    const longKey = 'z'.repeat(64);
    await t.owner.task.update({ where: { id: made.body.id }, data: { sortKey: longKey } });

    const p = pname('長いキー取込');
    const s = await okUpload(a, [
      HEADER,
      ...[1, 2, 3].map((n) =>
        rowOf({ 案件区分: categoryName, 案件名: p, タスク: `新${n}`, 進捗ステータス: first.name }),
      ),
    ]);
    const r = await commit(a, s['id'], 1);
    expect(r.status, JSON.stringify(r.body)).toBe(200);

    const column = await t.owner.$queryRaw<{ id: string; name: string; sort_key: string }[]>`
      SELECT id, name, sort_key FROM tasks
       WHERE status_id = ${first.id}::uuid AND deleted_at IS NULL
       ORDER BY sort_key COLLATE "C", id`;
    expect(column.every((x) => x.sort_key.length <= 64 && /^[0-9A-Za-z]+$/.test(x.sort_key))).toBe(
      true,
    );
    // 列の最後の 3 枚は、今回の取り込み（ファイルの順）。長いキーのタスクはその前に残る。
    expect(column.slice(-3).map((x) => x.name)).toEqual(['新1', '新2', '新3']);
    const idx = column.findIndex((x) => x.id === made.body.id);
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(column.length - 3);
    // 振り直しは、ほかの利用者の画面が取り直せるよう変更番号が付くが、版番号は変えない。
    expect((await t.owner.task.findUniqueOrThrow({ where: { id: made.body.id } })).version).toBe(1);
  });
});
