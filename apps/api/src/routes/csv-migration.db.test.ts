/**
 * 移行の通しの試験（API 5.5 #3。REQ-048・NFR-021。RV5-003）。
 * Excel の形の 13 列の CSV（記入例の行つき。工数・終了日時・進捗ステータスが空の行、予定工数か実工数の一方だけの行、
 * 日付のシリアル値・`2026/9/30`・`2026/9/15 9:00`・`-0.5` を含む）を、Shift_JIS（CP932）と BOM 付き UTF-8 の両方で
 * 取り込み → 確定 → #58 で出力 → B〜M 列を比べる。
 * 比べ方は **暫定**（発注者の確認待ち。C-05 の続き）：`test-support/migration-compare.ts` の 1 か所にまとめてある。
 * 実行：pnpm --filter @app/api test:db
 */
import { parse } from 'csv-parse/sync';
import iconv from 'iconv-lite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-support/db-app.js';
import {
  compareMigrationRow,
  MIGRATION_COLUMNS,
  type MigrationColumn,
  type MigrationRow,
} from '../test-support/migration-compare.js';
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
let categoryName: string;
let defaultStatus: string;
let doneStatus: string;
const projectNames: string[] = [];

const HEADER13 = ['No.', ...MIGRATION_COLUMNS];

/** Excel が書く CSV（必要なセルだけ二重引用符で囲む）。 */
function excelCsv(rows: string[][]): string {
  const cell = (c: string): string => (/[",\r\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c);
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

const sjis = (text: string): Buffer => iconv.encode(text, 'windows-31j');
const utf8Bom = (text: string): Buffer => Buffer.from(`\uFEFF${text}`, 'utf8');

type SourceRow = { no: string; v: Partial<MigrationRow> };

beforeAll(async () => {
  t = await createTestApp();
  const category = await t.owner.category.findFirstOrThrow({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });
  categoryName = category.name;
  const statuses = await t.owner.status.findMany({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });
  defaultStatus = statuses[0]!.name;
  doneStatus = statuses.find((s) => s.isDone)!.name;
});

afterAll(async () => {
  const projects = await t.owner.project.findMany({
    where: { name: { in: projectNames } },
    select: { id: true },
  });
  await t.owner.task.deleteMany({ where: { projectId: { in: projects.map((p) => p.id) } } });
  await t.close();
});

describe('移行の通し試験：Excel 13 列 → 取り込み → 確定 → 出力 → B〜M 列の比較（NFR-021）', () => {
  for (const [label, encode] of [
    ['Shift_JIS（CP932）', sjis],
    ['UTF-8（BOM あり）', utf8Bom],
  ] as const) {
    it(`${label}：記入例を除いた全行の B〜M 列が一致する。予実差異は元の M 列と数値で一致`, async () => {
      const admin = await newAdmin(t);
      const member = await newUser(t, 'member');
      const projectA = uniqueName('移行A');
      const projectB = uniqueName('移行B');
      projectNames.push(projectA, projectB);
      const unmatched = '移行元の未登録者';

      const base = (project: string, v: Partial<MigrationRow>): Partial<MigrationRow> => ({
        案件区分: categoryName,
        案件名: project,
        ...v,
      });
      const sources: SourceRow[] = [
        // 記入例の行（No. が 0、案件名が（記入例）で始まる）：取り込まれない。
        { no: '0', v: base('（記入例）サンプル案件', { タスク: '記入例のタスク' }) },
        // すべてが埋まった行。Excel の形（年月日の区切りが `/`、先頭 0 なし、時刻が `9:00`、差異が `-0.5`）。
        {
          no: '1',
          v: base(projectA, {
            タスク: '設計',
            進捗ステータス: doneStatus,
            予定納期: '2026/9/30',
            '予定工数(h)': '8',
            予定担当者: member.user.displayName,
            実担当者: member.user.displayName,
            開始日時: '2026/9/15 9:00',
            終了日時: '2026/9/15 17:30',
            '実工数(h)': '7.5',
            '予実差異工数(h)': '-0.5',
          }),
        },
        // 工数・終了日時・進捗ステータスが空の行。日付は Excel のシリアル値。
        {
          no: '2',
          v: base(projectA, { タスク: '実装', 予定納期: '46295', 開始日時: '2026/9/16 10:15' }),
        },
        // 予定工数だけ・実工数だけの行（予実差異は空）。
        { no: '3', v: base(projectB, { タスク: '予定だけ', '予定工数(h)': '4' }) },
        { no: '4', v: base(projectB, { タスク: '実績だけ', '実工数(h)': '1.25' }) },
        // 未登録の担当者（未設定にする）と、危険な先頭文字で始まる値（出力側に ' が付き、U で戻る）。
        {
          no: '5',
          v: base(projectB, {
            タスク: '=SUM(A1)',
            実担当者: unmatched,
            予定納期: '2026-10-05',
            '予定工数(h)': '2.50',
            '実工数(h)': '3',
            '予実差異工数(h)': '0.5',
          }),
        },
        { no: '6', v: base(projectB, { タスク: '-保留', 予定担当者: unmatched }) },
        // 前後と全角の空白（取り込みで除く）。
        { no: '7', v: base(projectB, { タスク: '\u3000前後の空白\u3000' }) },
      ];

      const text = excelCsv([
        HEADER13,
        ...sources.map((s) => [s.no, ...MIGRATION_COLUMNS.map((c) => s.v[c] ?? '')]),
      ]);
      const up = await uploadCsv(t, admin.l, encode(text));
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      expect(up.body.encoding).toBe(label.startsWith('Shift_JIS') ? 'Shift_JIS' : 'UTF-8');
      expect(up.body.excludedExampleRows).toBe(1);
      expect(up.body.totalRows).toBe(sources.length - 1);
      expect(up.body.unmatchedAssignees.map((u: { sourceName: string }) => u.sourceName)).toEqual([
        unmatched,
      ]);

      // 登録ユーザーにない担当者は「未設定」にして、元の名前をメモに残す。
      const put = await api(t, 'PUT', `/csv-imports/${up.body.id}/assignee-mapping`, admin.l, {
        version: up.body.version,
        mappings: [{ sourceName: unmatched, userId: null }],
      });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const done = await api(t, 'POST', `/csv-imports/${up.body.id}/commit`, admin.l, {
        version: put.body.version,
      });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      expect(done.body.created.tasks).toBe(sources.length - 1);

      // #58 で出力（取り込んだ 2 つのプロジェクト。出力は登録順＝ファイルの行の順）。
      const ids = (done.body.createdProjects as { id: string; name: string }[]).map((p) => p.id);
      const exp = await api(
        t,
        'GET',
        `/tasks/export?${ids.map((id) => `projectId=${id}`).join('&')}`,
        admin.l,
      );
      expect(exp.status).toBe(200);
      const exported: string[][] = parse((exp.body as string).replace(/^\uFEFF/, ''));
      const [head, ...body] = exported;
      expect(body).toHaveLength(sources.length - 1);
      const outRow = (r: string[]): MigrationRow =>
        Object.fromEntries(
          MIGRATION_COLUMNS.map((c) => [c, r[(head ?? []).indexOf(c)] ?? '']),
        ) as Record<MigrationColumn, string>;

      const compared = sources.filter((s) => s.no !== '0');
      const differences: string[] = [];
      compared.forEach((s, i) => {
        const source = Object.fromEntries(
          MIGRATION_COLUMNS.map((c) => [c, s.v[c] ?? '']),
        ) as Record<MigrationColumn, string>;
        const diffs = compareMigrationRow(source, outRow(body[i] ?? []), {
          defaultStatus,
          // 一致した名前はその利用者の表示名、未設定にした名前は空。
          assignee: (name) => (name === member.user.displayName ? member.user.displayName : ''),
        });
        for (const d of diffs) differences.push(`No.${s.no}：${d}`);
      });
      expect(differences).toEqual([]);

      // 元の M 列（予実差異）と、出力の M 列が数値で一致（No.1：-0.5、No.5：0.5）。差異が空の行は空のまま。
      const variance = (no: string): string => {
        const i = compared.findIndex((s) => s.no === no);
        return outRow(body[i] ?? [])['予実差異工数(h)'];
      };
      expect(Number(variance('1'))).toBe(-0.5);
      expect(Number(variance('5'))).toBe(0.5);
      expect(variance('3')).toBe('');
      expect(variance('4')).toBe('');

      // 未設定にした名前は、メモに残る（予定→実の順）。
      const memo = (no: string): string => {
        const i = compared.findIndex((s) => s.no === no);
        return (body[i] ?? [])[(head ?? []).indexOf('メモ')] ?? '';
      };
      expect(memo('5')).toBe(`移行元の実担当者：${unmatched}`);
      expect(memo('6')).toBe(`移行元の予定担当者：${unmatched}`);
      expect(memo('1')).toBe('');
    }, 60_000);
  }

  it('元の M 列が Excel の式の結果で、予定工数・実工数の一方が空なのに値が入っている行は、出力では空になり不一致として報告される（REQ-015。扱いは発注者に確認）', async () => {
    const admin = await newAdmin(t);
    const project = uniqueName('移行式');
    projectNames.push(project);
    const source: MigrationRow = {
      案件区分: categoryName,
      案件名: project,
      タスク: '式の結果の行',
      進捗ステータス: '',
      予定納期: '',
      '予定工数(h)': '',
      予定担当者: '',
      実担当者: '',
      開始日時: '',
      終了日時: '',
      '実工数(h)': '3',
      '予実差異工数(h)': '-8', // 予定工数が空なのに `=L-G` の結果（0 - 8 ではなく、空のセルを 0 として計算した値）が入っている
    };
    const up = await uploadCsv(
      t,
      admin.l,
      utf8Bom(excelCsv([HEADER13, ['1', ...MIGRATION_COLUMNS.map((c) => source[c])]])),
    );
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const done = await api(t, 'POST', `/csv-imports/${up.body.id}/commit`, admin.l, {
      version: up.body.version,
    });
    expect(done.status).toBe(200);
    const exp = await api(
      t,
      'GET',
      `/tasks/export?projectId=${done.body.createdProjects[0].id}`,
      admin.l,
    );
    const records: string[][] = parse((exp.body as string).replace(/^\uFEFF/, ''));
    const [head, row] = records;
    const out = Object.fromEntries(
      MIGRATION_COLUMNS.map((c) => [c, (row ?? [])[(head ?? []).indexOf(c)] ?? '']),
    ) as Record<MigrationColumn, string>;
    const diffs = compareMigrationRow(source, out, {
      defaultStatus,
      assignee: () => '',
    });
    // 不一致は予実差異の 1 件だけ（ほかの列は一致）。
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toContain('予実差異工数(h)');
    expect(out['予実差異工数(h)']).toBe('');
  });

  it('文字コードの判定：Shift_JIS のファイルを UTF-8 として読んだ文字化けや、壊れた並びは黙って取り込まない（400）', async () => {
    const admin: Actor = await newAdmin(t);
    // Shift_JIS の途中を切った（2 バイト目がない）ファイル。UTF-8 としても Shift_JIS としても厳密に読めない。
    const broken = Buffer.concat([
      sjis('案件区分,案件名,タスク\r\n新規開発,P,'),
      Buffer.from([0x83]),
    ]);
    const r = await uploadCsv(t, admin.l, broken);
    expectProblem(r, 400, 'CSV_VALIDATION_FAILED');
    expect(r.body.errors[0].code).toBe('CSV_FILE_UNREADABLE');
  });
});
