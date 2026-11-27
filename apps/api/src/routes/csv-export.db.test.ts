/**
 * CSV 出力 #58（API 4.9。DES-062・064）の結合試験。
 * 形式（BOM・CRLF・全値を引用符）、一覧との行数・順序の一致（REQ-047）、CSV インジェクション対策（出力した全セルを検査）、
 * 絞り込み・権限の範囲、監査ログ、往復（出力 → 取り込み → 全項目が一致。REQ-051）、5,000 行の性能（NFR-003）。
 * 実行：pnpm --filter @app/api test:db
 */
import { parse } from 'csv-parse/sync';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CSV_COLUMNS } from '@app/shared';
import { createTestApp, type TestApp } from '../test-support/db-app.js';
import {
  api,
  expectProblem,
  newAdmin,
  newUser,
  uniqueName,
  uploadCsv,
  type Actor,
} from '../test-support/api.js';

let t: TestApp;
let admin: Actor;
let member: Actor;
let viewer: Actor;
let outsider: Actor;
let categoryId: string;
let statusIds: string[] = [];
let projectId: string;
let projectName: string;
const projectIds: string[] = [];

const ch = (...codes: number[]): string => String.fromCodePoint(...codes);
const ZWSP = ch(0x200b);

/** 出力した CSV を行列にする（BOM を除く）。 */
function records(csv: string): string[][] {
  const rows: string[][] = parse(csv.replace(/^\uFEFF/, ''), { relax_column_count: false });
  return rows;
}

async function newProject(name = uniqueName('出力試験')): Promise<string> {
  const r = await api(t, 'POST', '/projects', admin.l, { name, categoryId });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  projectIds.push(r.body.id as string);
  return r.body.id as string;
}

async function addMember(pid: string, a: Actor): Promise<void> {
  const r = await api(t, 'POST', `/projects/${pid}/members`, admin.l, { userId: a.user.id });
  expect([200, 201]).toContain(r.status);
}

async function task(
  pid: string,
  body: Record<string, unknown>,
): Promise<{ id: string; version: number }> {
  const r = await api(t, 'POST', '/tasks', admin.l, { projectId: pid, ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; version: number };
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
  viewer = await newUser(t, 'viewer');
  outsider = await newUser(t, 'member');
  const category = await t.owner.category.findFirstOrThrow({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });
  categoryId = category.id;
  statusIds = (
    await t.owner.status.findMany({
      where: { deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    })
  ).map((s) => s.id);
  projectName = uniqueName('出力試験主');
  projectId = await newProject(projectName);
  await addMember(projectId, member);
  await addMember(projectId, viewer);
});

afterAll(async () => {
  // 自分が作ったタスクだけを消す（共有の状態を使うため。ほかの試験の行に触れない）。
  await t.owner.task.deleteMany({ where: { projectId: { in: projectIds } } });
  await t.close();
});

describe('形式（API 4.9・基本設計 5.7）', () => {
  it('BOM 付き UTF-8・CRLF・すべての値を二重引用符で囲む。見出しは 20 列', async () => {
    await task(projectId, { name: 'タスク "引用" ,コンマ', memo: '1行目\n2行目' });
    const r = await api(t, 'GET', `/tasks/export?projectId=${projectId}`, admin.l);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(String(r.headers['content-disposition'])).toMatch(
      /^attachment; filename="tasks-\d{8}-\d{4}\.csv"$/,
    );
    expect([...r.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM
    const text = r.body as string;
    const lines = text.slice(1).split('\r\n');
    expect(lines.at(-1)).toBe(''); // 最後も CRLF
    const header = records(text)[0];
    expect(header).toEqual(CSV_COLUMNS.map((c) => c.header));
    // すべての値が引用符で囲まれている（セルの中の改行は LF のまま）。
    expect(text).toContain('"タスク ""引用"" ,コンマ"');
    expect(text).toContain('"1行目\n2行目"');
    const rawFirst = text.slice(1).split('\r\n')[0] ?? '';
    expect(rawFirst.startsWith('"No.","案件区分"')).toBe(true);
    // 引用符のない（囲まれていない）値がない：行を解析すると、囲みの外のコンマ区切りがすべて "," になる。
    expect(/^"/.test(rawFirst) && /"$/.test(rawFirst)).toBe(true);
  });

  it('列の値：No. は 1 からの連番・日付・工数 2 桁・日時は日本時間 hh:mm・予実差異・工程・進捗率・タスク ID・最終更新者', async () => {
    const pid = await newProject();
    await addMember(pid, member);
    const proc = await api(t, 'POST', `/projects/${pid}/processes`, admin.l, { name: '設計工程' });
    const a = await task(pid, {
      name: '詳細タスク',
      processId: proc.body.id,
      plannedStartDate: '2026-09-01',
      plannedEndDate: '2026-09-30',
      plannedHours: '8',
      actualHours: '3.5',
      plannedAssigneeId: member.user.id,
      actualAssigneeId: member.user.id,
      actualStartAt: '2026-09-15T09:00:00+09:00',
      actualEndAt: '2026-09-15T17:30:00+09:00',
      progress: 40,
      memo: 'メモ本文',
    });
    await task(pid, { name: '空のタスク' });
    const r = await api(t, 'GET', `/tasks/export?projectId=${pid}`, admin.l);
    const rows = records(r.body as string);
    expect(rows).toHaveLength(3);
    const col = (row: string[], header: string): string =>
      row[CSV_COLUMNS.findIndex((c) => c.header === header)] ?? '<なし>';
    const first = rows[1] ?? [];
    expect(first.length).toBe(20);
    expect(col(first, 'No.')).toBe('1');
    expect(col(first, '案件区分')).toBeTruthy();
    expect(col(first, 'タスク')).toBe('詳細タスク');
    expect(col(first, '予定納期')).toBe('2026-09-30');
    expect(col(first, '予定工数(h)')).toBe('8.00');
    expect(col(first, '予定担当者')).toBe(member.user.displayName);
    expect(col(first, '実担当者')).toBe(member.user.displayName);
    expect(col(first, '開始日時')).toBe('2026-09-15 09:00');
    expect(col(first, '終了日時')).toBe('2026-09-15 17:30');
    expect(col(first, '実工数(h)')).toBe('3.50');
    expect(col(first, '予実差異工数(h)')).toBe('-4.50'); // 負の数は無害化せず、数値のまま
    expect(col(first, '工程')).toBe('設計工程');
    expect(col(first, '予定開始日')).toBe('2026-09-01');
    expect(col(first, '進捗率')).toBe('40');
    expect(col(first, 'メモ')).toBe('メモ本文');
    expect(col(first, 'タスクID')).toBe(a['id']);
    expect(col(first, '最終更新者')).toBe(admin.user.displayName);
    expect(col(first, '最終更新日時')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // 未入力は空（""）。予実差異もどちらかが空なら空。
    const second = rows[2] ?? [];
    expect(col(second, 'No.')).toBe('2');
    for (const h of [
      '予定納期',
      '予定工数(h)',
      '予定担当者',
      '開始日時',
      '実工数(h)',
      '予実差異工数(h)',
      '工程',
      '予定開始日',
      'メモ',
    ]) {
      expect(col(second, h), h).toBe('');
    }
  });
});

describe('一覧との一致（REQ-047）：行数と順序', () => {
  it('既定（登録順）・並べ替え・絞り込みのどれでも、出力の ID の並びが GET /tasks と同じ', async () => {
    const pid = await newProject();
    await addMember(pid, member);
    const other = await newUser(t, 'member');
    await addMember(pid, other);
    const names = ['い', 'あ', 'う', 'え', 'お'];
    for (const [i, n] of names.entries()) {
      await task(pid, {
        name: `${n}-${i}`,
        plannedEndDate: i === 3 ? null : `2026-10-${String(10 - i).padStart(2, '0')}`,
        plannedAssigneeId: i % 2 === 0 ? member.user.id : null,
        actualAssigneeId: i === 1 ? other.user.id : null,
        statusId: statusIds[i % 3],
      });
    }
    const cases = [
      '',
      '&sort=name:asc',
      '&sort=name:desc',
      '&sort=plannedEndDate:asc',
      '&sort=plannedEndDate:desc',
      '&sort=no:desc',
      `&plannedAssigneeId=${member.user.id}`,
      `&plannedAssigneeId=${member.user.id}&plannedAssigneeId=none`,
      '&plannedAssigneeId=none',
      `&actualAssigneeId=${other.user.id}&actualAssigneeId=none`,
      `&statusId=${statusIds[0]}`,
      '&plannedEndFrom=2026-10-07&plannedEndTo=2026-10-09',
      '&sort=status:asc',
    ];
    for (const q of cases) {
      const list = await api(t, 'GET', `/tasks?projectId=${pid}&limit=1000${q}`, admin.l);
      const exp = await api(t, 'GET', `/tasks/export?projectId=${pid}${q}`, admin.l);
      expect(exp.status, `${q}: ${JSON.stringify(exp.body)}`).toBe(200);
      const rows = records(exp.body as string).slice(1);
      const idCol = CSV_COLUMNS.findIndex((c) => c.key === 'taskId');
      expect(
        rows.map((x) => x[idCol]),
        q,
      ).toEqual(list.body.items.map((i: { id: string }) => i.id));
      expect(rows.map((x) => x[0])).toEqual(rows.map((_, i) => String(i + 1)));
    }
  });

  it('同じ時刻に作った行も、登録順（seq）で出る', async () => {
    const pid = await newProject();
    const names = ['い', 'あ', 'う', 'え'].map((n) => `${n}-${uniqueName('S')}`);
    await t.owner.task.createMany({
      data: names.map((name) => ({
        projectId: pid,
        name,
        statusId: statusIds[0] ?? '',
        sortKey: 'a0',
        createdById: admin.user.id,
        updatedById: admin.user.id,
      })),
    });
    const exp = await api(t, 'GET', `/tasks/export?projectId=${pid}`, admin.l);
    const taskCol = CSV_COLUMNS.findIndex((c) => c.key === 'task');
    expect(
      records(exp.body as string)
        .slice(1)
        .map((x) => x[taskCol]),
    ).toEqual(names);
  });

  it('全体に共通の登録順 seq は出力しない：No. は出力した行の 1 からの連番（SEC-095）', async () => {
    const exp = await api(t, 'GET', `/tasks/export?projectId=${projectId}`, admin.l);
    const rows = records(exp.body as string).slice(1);
    expect(rows.map((x) => x[0])).toEqual(rows.map((_, i) => String(i + 1)));
    const seqs = (await t.owner.task.findMany({ where: { projectId }, select: { seq: true } })).map(
      (x) => String(x.seq),
    );
    // 行番号の列に seq が出ていない（seq が 1 から始まる連番と偶然同じにならない大きな値を含むはず）。
    expect(rows.some((x) => seqs.includes(x[0] ?? '') && Number(x[0]) > rows.length)).toBe(false);
  });
});

describe('CSV インジェクション対策（DES-064）', () => {
  it('危険な先頭文字の値を、プロジェクト名・タスク名・メモ・担当者名に入れて出力すると、文字列の列に危険な先頭文字のセルがない', async () => {
    const dangerous = [
      '=1+1',
      '-保留',
      '+α',
      '@x',
      "'=x",
      "''=x",
      `${ZWSP}=1+1`,
      `${ch(0xff1d)}SUM(A1)`,
      `${ch(0xff0b)}1`,
      `${ch(0xff0d)}1`,
      `${ch(0xff20)}x`,
      `${ch(0x2212)}5`,
    ];
    // プロジェクト名・メモは複数の文字種を許す。タスク名は 1 行の集合（ZWSP は保存できない）。
    const pid = await newProject(`=HYPERLINK("http://example.invalid")-${uniqueName('P')}`);
    await addMember(pid, member);
    const tasks: string[] = [];
    for (const [i, d] of dangerous.entries()) {
      const name = d.includes(ZWSP) ? `zw${i}` : d;
      tasks.push(name);
      const r = await api(t, 'POST', '/tasks', admin.l, {
        projectId: pid,
        name,
        memo: d,
        plannedHours: '1.5',
      });
      expect(r.status, `${d}: ${JSON.stringify(r.body)}`).toBe(201);
    }
    const exp = await api(t, 'GET', `/tasks/export?projectId=${pid}`, admin.l);
    const rows = records(exp.body as string).slice(1);
    expect(rows).toHaveLength(dangerous.length);
    const dangerousStart = new RegExp(
      `^'*[\\p{White_Space}${ZWSP}-${ch(0x200d)}${ch(0x2060)}${ch(0xfeff)}]*[=+\\-@\\t\\r${ch(0xff1d, 0xff0b, 0xff0d, 0xff20, 0x2212)}]`,
      'u',
    );
    const textCols = CSV_COLUMNS.map((c, i) => [c, i] as const).filter(([c]) => c.kind === 'text');
    for (const row of rows) {
      for (const [c, i] of textCols) {
        const v = row[i] ?? '';
        // 先頭が危険な文字のセルは、E が付けた先頭の ' で始まる（式として解釈されない）。
        expect(/^[=+\-@\t\r]/.test(v), `${c.header}: ${v}`).toBe(false);
        if (dangerousStart.test(v)) expect(v.startsWith("'"), `${c.header}: ${v}`).toBe(true);
      }
    }
    const taskCol = CSV_COLUMNS.findIndex((c) => c.key === 'task');
    expect(rows[0]?.[taskCol]).toBe("'=1+1");
    expect(rows[1]?.[taskCol]).toBe("'-保留");
    // 案件名（プロジェクト名）も同じ。
    const projectCol = CSV_COLUMNS.findIndex((c) => c.key === 'project');
    expect(rows[0]?.[projectCol]?.startsWith("'=HYPERLINK")).toBe(true);
    // 数値の列は無害化しない（-4.50 が数値として残る）：実工数だけ入れたタスクで確かめる。
    const neg = await task(pid, { name: '負の差異', plannedHours: '5', actualHours: '0.5' });
    const exp2 = await api(t, 'GET', `/tasks/export?projectId=${pid}&sort=no:desc`, admin.l);
    const varianceCol = CSV_COLUMNS.findIndex((c) => c.key === 'hoursVariance');
    expect(records(exp2.body as string)[1]?.[varianceCol]).toBe('-4.50');
    expect(neg['id']).toBeTruthy();
  });

  it("担当者の表示名・最終更新者も対象（管理者が設定できる項目）：= で始まる表示名は先頭に ' が付く", async () => {
    const evil = await newUser(t, 'member');
    await t.owner.user.update({
      where: { id: evil.user.id },
      data: { displayName: `=cmd|' /C calc'!A0-${uniqueName('名')}`.slice(0, 50) },
    });
    const pid = await newProject();
    await addMember(pid, evil);
    await addMember(pid, member);
    await task(pid, { name: 'x', plannedAssigneeId: evil.user.id });
    const exp = await api(t, 'GET', `/tasks/export?projectId=${pid}`, admin.l);
    const col = CSV_COLUMNS.findIndex((c) => c.key === 'plannedAssignee');
    expect(records(exp.body as string)[1]?.[col]?.startsWith("'=cmd")).toBe(true);
  });
});

describe('権限の範囲・入力の検査・監査', () => {
  it('管理者は全プロジェクト、担当者・閲覧者はメンバーのプロジェクトだけ。メンバーでない projectId は 404', async () => {
    const pid = await newProject();
    await task(pid, { name: '見えないタスク' });
    const all = await api(t, 'GET', '/tasks/export', outsider.l);
    expect(all.status).toBe(200);
    expect(all.body as string).not.toContain('見えないタスク');
    expectProblem(
      await api(t, 'GET', `/tasks/export?projectId=${pid}`, outsider.l),
      404,
      'NOT_FOUND',
    );
    // 閲覧者もメンバーの範囲は出力できる（権限表 ○(M)）。
    const v = await api(t, 'GET', `/tasks/export?projectId=${projectId}`, viewer.l);
    expect(v.status).toBe(200);
    expect(records(v.body as string).length).toBeGreaterThan(1);
    // 管理者は全部。
    const a = await api(t, 'GET', `/tasks/export?projectId=${pid}`, admin.l);
    expect(a.body as string).toContain('見えないタスク');
  });

  it('limit・offset・未知のクエリは 400 UNKNOWN_FIELD（無視しない）', async () => {
    for (const q of ['limit=10', 'offset=0', 'foo=1', 'page=2']) {
      const r = await api(t, 'GET', `/tasks/export?${q}`, admin.l);
      expectProblem(r, 400, 'VALIDATION_FAILED');
      expect(r.body.errors[0]).toMatchObject({ field: q.split('=')[0], code: 'UNKNOWN_FIELD' });
    }
    expectProblem(
      await api(t, 'GET', '/tasks/export?sort=bad:asc', admin.l),
      400,
      'VALIDATION_FAILED',
    );
  });

  it('アーカイブ中のプロジェクトは、projectId を指定した出力に含まれる。指定しなければ含まれない（一覧と同じ）', async () => {
    const pid = await newProject();
    await task(pid, { name: 'アーカイブされるタスク' });
    expect((await api(t, 'POST', `/projects/${pid}/archive`, admin.l, { version: 1 })).status).toBe(
      200,
    );
    const withId = await api(t, 'GET', `/tasks/export?projectId=${pid}`, admin.l);
    expect(withId.body as string).toContain('アーカイブされるタスク');
    const without = await api(t, 'GET', '/tasks/export', admin.l);
    expect(without.body as string).not.toContain('アーカイブされるタスク');
  });

  it('出力の事実（行数・条件）を監査ログ csv.export に残す。メモ・名前などの内容は入れない', async () => {
    const before = await t.owner.auditLog.count({ where: { action: 'csv.export' } });
    const r = await api(t, 'GET', `/tasks/export?projectId=${projectId}&sort=name:asc`, admin.l);
    expect(r.status).toBe(200);
    const rows = records(r.body as string).length - 1;
    const logs = await t.owner.auditLog.findMany({
      where: { action: 'csv.export', actorUserId: admin.user.id },
      orderBy: { id: 'desc' },
      take: 1,
    });
    expect(await t.owner.auditLog.count({ where: { action: 'csv.export' } })).toBe(before + 1);
    expect(logs[0]?.result).toBe('success');
    const detail = logs[0]?.detail as { rowCount: number; filter: Record<string, unknown> };
    expect(detail.rowCount).toBe(rows);
    expect(detail.filter['projectId']).toEqual([projectId]);
    expect(detail.filter['sort']).toEqual({ field: 'name', direction: 'asc' });
    expect(JSON.stringify(detail)).not.toContain('タスク');
  });

  it('未ログインは 401、CSRF は GET なので不要', async () => {
    expectProblem(await api(t, 'GET', '/tasks/export', null), 401, 'UNAUTHENTICATED');
  });
});

describe('往復（REQ-051）：出力 → 取り込み → 全項目が一致', () => {
  it('工程・予定開始日・メモ（改行・コンマ・引用符・絵文字）・進捗率・危険な先頭文字の値を含む 5 件以上が、取り込みで元の値に戻る', async () => {
    const src = await newProject(uniqueName('往復元'));
    await addMember(src, member);
    const proc = await api(t, 'POST', `/projects/${src}/processes`, admin.l, { name: '工程A' });
    const memos = [
      '1行目\n2行目,コンマ "引用" 😀',
      "'=x",
      '=cmd|calc',
      '-メモ\n@行',
      null,
      '普通のメモ',
    ];
    for (const [i, memo] of memos.entries()) {
      await task(src, {
        name: ['=SUM(A1)', '-保留', '+α 対応', "'=x", '@担当', '普通'][i] ?? `T${i}`,
        memo,
        processId: i % 2 === 0 ? proc.body.id : null,
        plannedStartDate: i === 0 ? '2026-09-01' : null,
        plannedEndDate: i < 3 ? '2026-09-30' : null,
        plannedHours: i === 1 ? '2.5' : null,
        actualHours: i === 1 ? '1' : null,
        actualStartAt: i === 2 ? '2026-09-15T09:00:00+09:00' : null,
        actualEndAt: i === 2 ? '2026-09-15T10:00:00+09:00' : null,
        plannedAssigneeId: i === 0 ? member.user.id : null,
        progress: i * 20,
        statusId: statusIds[i % 3],
      });
    }
    const exp = await api(t, 'GET', `/tasks/export?projectId=${src}`, admin.l);
    expect(exp.status).toBe(200);
    // 出力した CSV の「案件名」を新しい名前に書き換えて（同名のプロジェクトがない環境の代わり）取り込む。
    const dst = uniqueName('往復先');
    const text = (exp.body as string).replace(/^\uFEFF/, '');
    const rows: string[][] = parse(text);
    const projectCol = CSV_COLUMNS.findIndex((c) => c.key === 'project');
    const rewritten = rows.map((r, i) =>
      i === 0 ? r : r.map((c, j) => (j === projectCol ? dst : c)),
    );
    const csv = rewritten
      .map((r) => r.map((c) => `"${c.replaceAll('"', '""')}"`).join(','))
      .join('\r\n');
    const up = await uploadCsv(t, admin.l, Buffer.from(`\uFEFF${csv}\r\n`));
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.totalRows).toBe(memos.length);
    expect(up.body.unmatchedAssignees).toEqual([]);
    // 危険な先頭文字の値（E で ' が付いた）は、先頭の ' を外して取り込む旨を警告で示す。
    expect(up.body.warnings.map((w: { code: string }) => w.code)).toContain(
      'LEADING_APOSTROPHE_REMOVED',
    );

    const admin2 = await newAdmin(t);
    const up2 = await uploadCsv(t, admin2.l, Buffer.from(`\uFEFF${csv}\r\n`));
    expect(up2.status).toBe(201);
    const commit = await api(t, 'POST', `/csv-imports/${up2.body.id}/commit`, admin2.l, {
      version: up2.body.version,
    });
    expect(commit.status, JSON.stringify(commit.body)).toBe(200);
    expect(commit.body.created.tasks).toBe(memos.length);

    const dstProject = await t.owner.project.findUniqueOrThrow({ where: { name: dst } });
    projectIds.push(dstProject.id);
    const pick = (x: {
      name: string;
      memo: string | null;
      plannedStartDate: Date | null;
      plannedEndDate: Date | null;
      plannedHours: { toFixed: (n: number) => string } | null;
      actualHours: { toFixed: (n: number) => string } | null;
      actualStartAt: Date | null;
      actualEndAt: Date | null;
      plannedAssigneeId: string | null;
      actualAssigneeId: string | null;
      progress: number;
      statusId: string;
      process: { name: string } | null;
    }) => ({
      name: x.name,
      memo: x.memo,
      plannedStartDate: x.plannedStartDate?.toISOString() ?? null,
      plannedEndDate: x.plannedEndDate?.toISOString() ?? null,
      plannedHours: x.plannedHours?.toFixed(2) ?? null,
      actualHours: x.actualHours?.toFixed(2) ?? null,
      actualStartAt: x.actualStartAt?.toISOString() ?? null,
      actualEndAt: x.actualEndAt?.toISOString() ?? null,
      plannedAssigneeId: x.plannedAssigneeId,
      actualAssigneeId: x.actualAssigneeId,
      progress: x.progress,
      statusId: x.statusId,
      process: x.process?.name ?? null,
    });
    const include = { process: { select: { name: true } } } as const;
    const orig = (
      await t.owner.task.findMany({ where: { projectId: src }, orderBy: { seq: 'asc' }, include })
    ).map(pick);
    const copy = (
      await t.owner.task.findMany({
        where: { projectId: dstProject.id },
        orderBy: { seq: 'asc' },
        include,
      })
    ).map(pick);
    expect(copy).toEqual(orig); // 全項目が一致（ID・登録者・更新日時・並び順を除く）
    // もう一度出力すると、文字列の列に U を適用した結果が元の CSV と同じ（NFR-021 の測定方法）。
    const again = await api(t, 'GET', `/tasks/export?projectId=${dstProject.id}`, admin.l);
    const projCol = CSV_COLUMNS.findIndex((c) => c.key === 'project');
    const normalize = (rs: string[][]): string[][] =>
      rs
        .slice(1)
        .map((r) =>
          CSV_COLUMNS.map((c, i) =>
            c.key === 'no' ||
            c.key === 'taskId' ||
            c.key === 'updatedAt' ||
            c.key === 'lastUpdatedBy' ||
            i === projCol
              ? ''
              : (r[i] ?? ''),
          ),
        );
    expect(normalize(records(again.body as string))).toEqual(normalize(rows));
  });
});

describe('性能（NFR-003）：5,000 行を 10 秒以内', () => {
  it('5,000 件のタスクの出力が 10 秒以内で、行数が一致する', async () => {
    const pid = await newProject();
    await t.owner.task.createMany({
      data: Array.from({ length: 5_000 }, (_, i) => ({
        projectId: pid,
        name: `性能 ${i}`,
        statusId: statusIds[i % 5] ?? '',
        sortKey: 'a0',
        memo: 'メモ '.repeat(10),
        plannedEndDate: new Date('2026-10-01T00:00:00Z'),
        createdById: admin.user.id,
        updatedById: admin.user.id,
      })),
    });
    const started = Date.now();
    const r = await api(t, 'GET', `/tasks/export?projectId=${pid}`, admin.l);
    const elapsed = Date.now() - started;
    expect(r.status).toBe(200);
    expect(records(r.body as string)).toHaveLength(5_001);
    expect(elapsed).toBeLessThan(10_000);
  }, 60_000);
});

describe('同じ利用者の出力は同時に 1 本（SEC-098 ①・RV5-011）', () => {
  it('同時に 3 本送ると、少なくとも 1 本は 429 RATE_LIMITED（Retry-After つき）。成功した本文は完全。順に送れば受ける。別の利用者は影響しない', async () => {
    const pid = await newProject(uniqueName('出力同時'));
    for (let i = 0; i < 20; i++) await task(pid, { name: `同時${i}` });
    const other = await newAdmin(t);
    const url = `/tasks/export?projectId=${pid}`;
    // 1 本目を枠の中で確実に止める（BUG-004）。20 行の出力は数十ミリ秒で終わるため、3 本を Promise.all で送るだけでは、
    // 機械の速さ・混雑しだいで 2・3 本目が枠の空いた後に着き、429 が出ないことがあった。
    // tasks を ACCESS EXCLUSIVE でロックすると、枠を取った後の最初のタスクの読み取りで待つ（枠を取る前の認証・
    // プロジェクトの確認は tasks を読まない）。待ちの本数は pg_locks の未取得のロックで数える（時間に頼らない）。
    // 待ちの上限は経過時間で区切る（RVG-012）。2 回の待ちの合計（4 秒 × 2）が取引の timeout（15 秒）より十分短い。
    const WAIT_ON_TASKS_LIMIT_MS = 4_000;
    const waitingOnTasks = async (n: number): Promise<void> => {
      const started = Date.now();
      while (Date.now() - started < WAIT_ON_TASKS_LIMIT_MS) {
        const rows = await t.owner.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'relation' AND relation = 'tasks'::regclass AND NOT granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND pid <> pg_backend_pid()`;
        if ((rows[0]?.n ?? 0) >= n) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(
        `tasks のロックを待つ要求が ${n} 本にならない（${WAIT_ON_TASKS_LIMIT_MS}ms 待った。出力が枠を取れていないか、止まっていない）`,
      );
    };
    let first!: Promise<Awaited<ReturnType<typeof api>>>;
    let otherUser!: Promise<Awaited<ReturnType<typeof api>>>;
    const limited = await t.owner.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE tasks IN ACCESS EXCLUSIVE MODE`;
        first = api(t, 'GET', url, admin.l);
        await waitingOnTasks(1); // 1 本目は枠を取り、出力の途中で止まっている
        // 同じ利用者の 2・3 本目は、枠が埋まっているので 429。
        const rejected = await Promise.all([
          api(t, 'GET', url, admin.l),
          api(t, 'GET', url, admin.l),
        ]);
        // 別の利用者は影響しない（全体の同時の上限 2 本の内）。429 にならず、同じく出力の途中で待つ。
        otherUser = api(t, 'GET', url, other.l);
        await waitingOnTasks(2);
        return rejected;
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
    for (const r of limited) {
      expectProblem(r, 429, 'RATE_LIMITED');
      expect(r.headers['retry-after']).toBe('1');
    }
    // ロックを外すと、止めていた出力は完全な本文で終わる。
    for (const r of [await first, await otherUser]) {
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(records(r.body as string)).toHaveLength(21);
    }
    // 終わった後は、同じ利用者でも受ける。
    expect((await api(t, 'GET', url, admin.l)).status).toBe(200);
  });
});
