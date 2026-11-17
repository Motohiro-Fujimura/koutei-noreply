import { describe, expect, it } from 'vitest';
import {
  assigneeMappingRequestSchema,
  commitImportRequestSchema,
  CSV_BOM,
  CSV_COLUMNS,
  CSV_IMPORT_COLUMN_KEYS,
  csvColumnForHeader,
  csvDataLine,
  csvExportFileName,
  csvHeaderLine,
  escapeCsvText,
  exportTasksQuerySchema,
  isFormulaLike,
  normalizeCsvHeader,
  unescapeCsvText,
} from './csv.js';
import {
  FORBIDDEN_CHARS_MULTILINE,
  FORBIDDEN_CHARS_SINGLE_LINE,
  hasForbiddenChars,
} from './schemas.js';

/** ソースに見えない文字・全角記号を直接書かないため、番号から作る。 */
const ch = (...codes: number[]): string => String.fromCodePoint(...codes);
const ZWSP = ch(0x200b);
const WJ = ch(0x2060);
const BOM = ch(0xfeff);
const FULL_EQ = ch(0xff1d);
const FULL_PLUS = ch(0xff0b);
const FULL_MINUS = ch(0xff0d);
const FULL_AT = ch(0xff20);
const MINUS_SIGN = ch(0x2212);
const IDEOGRAPHIC_SPACE = ch(0x3000);

describe('E（出力のエスケープ）と U（取り込みの逆変換）', () => {
  it.each([
    ['=1+1', "'=1+1"],
    ['-保留', "'-保留"],
    ['+α', "'+α"],
    ['@x', "'@x"],
    ["'=x", "''=x"],
    ["''=x", "'''=x"],
    [`\t=x`, `'\t=x`],
    [`${FULL_EQ}SUM(A1)`, `'${FULL_EQ}SUM(A1)`],
    [`${FULL_PLUS}1`, `'${FULL_PLUS}1`],
    [`${FULL_MINUS}1`, `'${FULL_MINUS}1`],
    [`${FULL_AT}x`, `'${FULL_AT}x`],
    [`${MINUS_SIGN}5`, `'${MINUS_SIGN}5`],
    [`${ZWSP}=1+1`, `'${ZWSP}=1+1`],
    [`${WJ}=x`, `'${WJ}=x`],
    [`${BOM}=x`, `'${BOM}=x`],
    [` ${IDEOGRAPHIC_SPACE}=x`, `' ${IDEOGRAPHIC_SPACE}=x`],
  ])('E(%j) は先頭に ' + "'" + ' が付く', (input, expected) => {
    expect(escapeCsvText(input)).toBe(expected);
    expect(isFormulaLike(input)).toBe(true);
  });

  it.each([['a=b'], ["'abc"], [''], ['普通のタスク名'], ['1+1'], ["x'=1"], ['  '], ["'"], ["''"]])(
    'E(%j) は変えない（先頭が危険な文字でない）',
    (input) => {
      expect(escapeCsvText(input)).toBe(input);
      expect(isFormulaLike(input)).toBe(false);
    },
  );

  it("U は E が付けた先頭の ' を 1 つだけ外す。付いていない値は変えない", () => {
    expect(unescapeCsvText("'=1+1")).toBe('=1+1');
    expect(unescapeCsvText("''=x")).toBe("'=x");
    expect(unescapeCsvText("'abc")).toBe("'abc");
    expect(unescapeCsvText('=1')).toBe('=1');
    expect(unescapeCsvText("'")).toBe("'");
    expect(unescapeCsvText(`'${ZWSP}=x`)).toBe(`${ZWSP}=x`);
  });

  it("任意の文字列 v で U(E(v)) = v（先頭の ' の連続・全角・改行・絵文字・空文字を含む。API 5.2.4 (4)）", () => {
    // fast-check を足さず、固定の種の疑似乱数で網羅的に作る（結果が毎回同じになる）。
    let seed = 20_261_116;
    const rand = (n: number): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed % n;
    };
    const alphabet = [
      "'",
      "'",
      '=',
      '+',
      '-',
      '@',
      '\t',
      '\r',
      '\n',
      ' ',
      'a',
      'Z',
      '1',
      '日',
      '本',
      '😀',
      '"',
      ',',
      FULL_EQ,
      FULL_PLUS,
      FULL_MINUS,
      FULL_AT,
      MINUS_SIGN,
      ZWSP,
      WJ,
      BOM,
      IDEOGRAPHIC_SPACE,
    ];
    for (let i = 0; i < 20_000; i++) {
      const len = rand(8);
      let v = '';
      for (let k = 0; k < len; k++) v += alphabet[rand(alphabet.length)] ?? '';
      expect(unescapeCsvText(escapeCsvText(v))).toBe(v);
      // E の結果は、式として解釈されうる文字で始まらない（先頭が ' になるか、もともと安全）。
      const escaped = escapeCsvText(v);
      expect(/^[=+\-@\t\r]/.test(escaped)).toBe(false);
    }
  });
});

describe('列の定義表', () => {
  it('20 列。型付き（利用者の文字列を含まない）と文字列の列が、設計 5.1 のとおり', () => {
    expect(CSV_COLUMNS).toHaveLength(20);
    const typed = CSV_COLUMNS.filter((c) => c.kind === 'typed').map((c) => c.key);
    expect(typed).toEqual([
      'no',
      'plannedEndDate',
      'plannedHours',
      'actualStartAt',
      'actualEndAt',
      'actualHours',
      'hoursVariance',
      'plannedStartDate',
      'progress',
      'taskId',
      'updatedAt',
    ]);
    const text = CSV_COLUMNS.filter((c) => c.kind === 'text').map((c) => c.key);
    expect(text).toEqual([
      'category',
      'project',
      'task',
      'status',
      'plannedAssignee',
      'actualAssignee',
      'process',
      'memo',
      'lastUpdatedBy',
    ]);
  });

  it('1〜13 列目は今の Excel のタスク一覧と同じ見出し・並び', () => {
    expect(CSV_COLUMNS.slice(0, 13).map((c) => c.header)).toEqual([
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
    ]);
  });

  it('取り込む列は、読み飛ばす列（No.・予実差異・タスクID・最終更新者・最終更新日時）を含まない', () => {
    const skipped = ['no', 'hoursVariance', 'taskId', 'lastUpdatedBy', 'updatedAt'];
    for (const k of skipped) expect(CSV_IMPORT_COLUMN_KEYS).not.toContain(k);
    expect(CSV_IMPORT_COLUMN_KEYS).toHaveLength(15);
  });

  it('見出しの照合：別名・全角・前後の空白・大文字小文字を受ける', () => {
    expect(csvColumnForHeader('No')?.key).toBe('no');
    expect(csvColumnForHeader(' 案件名 ')?.key).toBe('project');
    expect(csvColumnForHeader('予定工数')?.key).toBe('plannedHours');
    expect(csvColumnForHeader('実工数(h)')?.key).toBe('actualHours');
    expect(csvColumnForHeader('予実差異工数（ｈ）')?.key).toBe('hoursVariance');
    expect(csvColumnForHeader(`${IDEOGRAPHIC_SPACE}タスク`)?.key).toBe('task');
    expect(csvColumnForHeader('知らない見出し')).toBeUndefined();
    expect(normalizeCsvHeader('ＮＯ.')).toBe('no.');
  });

  it('見出しの照合表は読み込み時に 1 回だけ作る：全見出し・別名が引け、__proto__・長すぎる値・巨大な値は速く undefined（SEC-097 ③）', () => {
    for (const c of CSV_COLUMNS) {
      expect(csvColumnForHeader(c.header)?.key).toBe(c.key);
      for (const a of 'aliases' in c ? c.aliases : [])
        expect(csvColumnForHeader(a)?.key).toBe(c.key);
    }
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(csvColumnForHeader(name)).toBeUndefined();
    }
    // 65 文字以上の値（trim の後）は照合しない。空白を足した正しい見出しは受ける。
    expect(csvColumnForHeader('案件名'.padEnd(65, 'あ'))).toBeUndefined();
    expect(csvColumnForHeader(IDEOGRAPHIC_SPACE.repeat(500) + '案件名')?.key).toBe('project');
    const started = Date.now();
    for (let i = 0; i < 100_000; i += 1) csvColumnForHeader('知らない見出し' + i);
    expect(csvColumnForHeader('あ'.repeat(5 * 1024 * 1024))).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe('出力の組み立て', () => {
  it('見出し行：すべての見出しを二重引用符で囲み、CRLF で終える', () => {
    const line = csvHeaderLine();
    expect(line.endsWith('\r\n')).toBe(true);
    expect(line.startsWith('"No.","案件区分","案件名","タスク"')).toBe(true);
    expect(line.split(',')).toHaveLength(20);
  });

  it('データ行：すべての値を囲み、" は "" にし、セルの中の改行は LF のまま。文字列の列にだけ E を通す', () => {
    const line = csvDataLine({
      no: '1',
      category: '新規開発',
      project: '=HYPERLINK("x")',
      task: '-保留',
      status: '未対応',
      plannedHours: '-4.50',
      memo: '1行目\n"2行目",と、コンマ',
      lastUpdatedBy: '@山田',
      taskId: '0a0b',
    });
    const cells = line.slice(0, -2);
    // 数値の列（-4.50）は無害化しない。文字列の列だけ ' が付く。
    expect(cells).toContain('"\'=HYPERLINK(""x"")"');
    expect(cells).toContain('"\'-保留"');
    expect(cells).toContain('"-4.50"');
    expect(cells).toContain('"1行目\n""2行目"",と、コンマ"');
    expect(cells).toContain('"\'@山田"');
    expect(line.endsWith('\r\n')).toBe(true);
    // 値のない列は空のセル。
    expect(cells.split('","').length).toBeGreaterThan(5);
  });

  it('型付きの列は E を通さない（負の数・数値として残る）。文字列の列は必ず通す（列の定義表で決まる）', () => {
    for (const c of CSV_COLUMNS) {
      const line = csvDataLine({ [c.key]: '=x' });
      const first = line.split('","').find((cell) => cell.includes('=x'));
      expect(first !== undefined).toBe(true);
      if (c.kind === 'text') expect(line).toContain('"\'=x"');
      else expect(line).not.toContain("'=x");
    }
  });

  it('BOM は U+FEFF、ファイル名は日本時間の日時', () => {
    expect(CSV_BOM).toBe(BOM);
    expect(CSV_BOM).toHaveLength(1);
    expect(csvExportFileName(new Date('2026-11-14T06:30:45Z'))).toBe('tasks-20261114-1530.csv');
    // 日付をまたぐ（UTC 15:00 ＝ 日本時間の翌日 0:00）。
    expect(csvExportFileName(new Date('2026-11-14T15:00:00Z'))).toBe('tasks-20261115-0000.csv');
  });
});

describe('#58 のクエリ', () => {
  it('一覧と同じ絞り込み・sort を受け、limit・offset・未知のキーは拒否する', () => {
    expect(
      exportTasksQuerySchema.safeParse({
        sort: 'name:desc',
        mine: 'true',
        plannedAssigneeId: 'none',
      }).success,
    ).toBe(true);
    expect(exportTasksQuerySchema.safeParse({ limit: '10' }).success).toBe(false);
    expect(exportTasksQuerySchema.safeParse({ offset: '0' }).success).toBe(false);
    expect(exportTasksQuerySchema.safeParse({ unknown: '1' }).success).toBe(false);
  });
});

describe('取り込みの要求', () => {
  const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  it('#61：version と mappings（userId は uuid か null）', () => {
    const ok = assigneeMappingRequestSchema.safeParse({
      version: 1,
      mappings: [
        { sourceName: '担当者Z', userId: uuid },
        { sourceName: '担当者Y', userId: null },
      ],
    });
    expect(ok.success).toBe(true);
    expect(assigneeMappingRequestSchema.safeParse({ version: 1, mappings: [] }).success).toBe(true);
    expect(
      assigneeMappingRequestSchema.safeParse({
        version: 1,
        mappings: [{ sourceName: 'x', userId: 'not-uuid' }],
      }).success,
    ).toBe(false);
    expect(
      assigneeMappingRequestSchema.safeParse({
        version: 1,
        mappings: [{ sourceName: '', userId: null }],
      }).success,
    ).toBe(false);
    expect(assigneeMappingRequestSchema.safeParse({ mappings: [] }).success).toBe(false);
  });

  it('#62：version だけ。余分なキーは拒否する', () => {
    expect(commitImportRequestSchema.safeParse({ version: 2 }).success).toBe(true);
    expect(commitImportRequestSchema.safeParse({ version: 0 }).success).toBe(false);
    expect(commitImportRequestSchema.safeParse({ version: 2, x: 1 }).success).toBe(false);
  });
});

describe('禁止文字の検査（取り込みも画面・API と同じ集合を使う。SEC-069・078・085）', () => {
  it('hasForbiddenChars は 1 行の集合と複数行の集合を使い分ける', () => {
    expect(hasForbiddenChars(`a${ZWSP}b`, false)).toBe(true); // ZWSP は 1 行の集合だけ
    expect(hasForbiddenChars(`a${ZWSP}b`, true)).toBe(false);
    expect(hasForbiddenChars(`a${ch(0x202e)}b`, true)).toBe(true); // 双方向の上書きは両方
    expect(hasForbiddenChars(`a${ch(0xe0041)}b`, true)).toBe(true); // タグ文字
    expect(hasForbiddenChars('a\u0007b', true)).toBe(true); // 制御文字
    expect(hasForbiddenChars('普通の文', false)).toBe(false);
    expect(FORBIDDEN_CHARS_SINGLE_LINE.test(ch(0x2800))).toBe(true);
    expect(FORBIDDEN_CHARS_MULTILINE.test(ch(0x2800))).toBe(false);
  });
});
