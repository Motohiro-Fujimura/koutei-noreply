import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import {
  CSV_COLUMNS,
  CSV_LIMITS,
  csvDataLine,
  csvHeaderLine,
  escapeCsvText,
  MAX_LENGTH,
  type CsvRowError,
} from '@app/shared';
import { validateCsv, type ValidationRefs, type ValidationResult } from './validate.js';

const ch = (...codes: number[]): string => String.fromCodePoint(...codes);
const ZWSP = ch(0x200b);
const RLO = ch(0x202e);
const BOM = ch(0xfeff);

const HEADER13 = [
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
];

/** 全部を二重引用符で囲まない、Excel が書くような CSV（必要なセルだけ囲む）。 */
function csv(rows: string[][], eol = '\r\n'): string {
  const cell = (c: string): string => (/[",\r\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c);
  return rows.map((r) => r.map(cell).join(',')).join(eol) + eol;
}
const utf8 = (text: string): Uint8Array => Buffer.from(text, 'utf8');
const utf8Bom = (text: string): Uint8Array => Buffer.from(BOM + text, 'utf8');
const sjis = (text: string): Uint8Array => iconv.encode(text, 'windows-31j');

function refs(overrides: Partial<ValidationRefs> = {}): ValidationRefs {
  return {
    statusNames: ['未対応', '対応中', '対応済み', '確認済み', '完了'],
    categoryNames: new Set(['新規開発', '保守運用']),
    projects: new Map([
      [
        '既存プロジェクト',
        {
          id: 'p-existing',
          categoryName: '新規開発',
          isArchived: false,
          processNames: new Set(['設計']),
        },
      ],
      [
        '古いプロジェクト',
        {
          id: 'p-old',
          categoryName: '保守運用',
          isArchived: true,
          processNames: new Set<string>(),
        },
      ],
    ]),
    users: new Map([
      ['山田太郎', { id: 'u-yamada', displayName: '山田太郎' }],
      ['佐藤花子', { id: 'u-sato', displayName: '佐藤花子' }],
    ]),
    ...overrides,
  };
}

function okResult(r: ValidationResult) {
  if (!r.ok) throw new Error(`検査に失敗: ${JSON.stringify(r.errors, null, 1)}`);
  return r;
}
function errorsOf(r: ValidationResult): CsvRowError[] {
  if (r.ok) throw new Error('エラーのはずが成功');
  return r.errors;
}

const row13 = (v: Partial<Record<string, string>> = {}): string[] =>
  HEADER13.map((h) => v[h] ?? '');

describe('Excel 13 列の移行（NFR-021・REQ-048）', () => {
  const rows = [
    HEADER13,
    // 記入例の行（No. が 0、案件名が（記入例）で始まる）は除外して数える。
    row13({ 'No.': '0', 案件区分: '新規開発', 案件名: '（記入例）サンプル', タスク: '例' }),
    row13({
      'No.': '1',
      案件区分: '新規開発',
      案件名: 'A案件',
      タスク: '設計',
      進捗ステータス: '対応中',
      予定納期: '2026/9/30',
      '予定工数(h)': '8',
      予定担当者: '山田太郎',
      実担当者: '山田太郎',
      開始日時: '2026/9/15 9:00',
      終了日時: '2026/9/15 17:30',
      '実工数(h)': '7.5',
      '予実差異工数(h)': '-0.5',
    }),
    // 工数・終了日時・進捗ステータスが空の行
    row13({ 'No.': '2', 案件区分: '新規開発', 案件名: 'A案件', タスク: '実装', 予定納期: '46295' }),
    // 予定工数だけ・実工数だけの行
    row13({
      'No.': '3',
      案件区分: '保守運用',
      案件名: 'B案件',
      タスク: '調査',
      '予定工数(h)': '2',
    }),
    row13({
      'No.': '4',
      案件区分: '保守運用',
      案件名: 'B案件',
      タスク: '報告',
      '実工数(h)': '1.25',
    }),
  ];

  for (const [label, encode] of [
    ['UTF-8（BOM あり）', utf8Bom],
    ['Shift_JIS（CP932）', sjis],
    ['UTF-8（BOM なし）', utf8],
  ] as const) {
    it(`${label}：記入例を除いて取り込め、値が一致する`, () => {
      const r = okResult(validateCsv(encode(csv(rows)), refs()));
      expect(r.encoding).toBe(label.startsWith('Shift_JIS') ? 'Shift_JIS' : 'UTF-8');
      expect(r.excludedExampleRows).toBe(1);
      expect(r.rows.map((x) => x.sourceNo)).toEqual(['1', '2', '3', '4']);
      // 行番号はレコード番号（見出しが 1、記入例が 2、No.1 が 3 …）。
      expect(r.rows.map((x) => x.rowNo)).toEqual([3, 4, 5, 6]);
      const first = r.rows[0]?.data;
      expect(first).toMatchObject({
        category: '新規開発',
        project: 'A案件',
        name: '設計',
        status: '対応中',
        plannedEndDate: '2026-09-30',
        plannedHours: '8.00',
        plannedAssignee: '山田太郎',
        actualAssignee: '山田太郎',
        actualStartAt: '2026-09-15T09:00:00+09:00',
        actualEndAt: '2026-09-15T17:30:00+09:00',
        actualHours: '7.50',
        progress: 0,
        process: null,
        memo: null,
      });
      // 空の状態は先頭の状態、空の工数・日時は null、Excel のシリアル値の日付は変換される。
      expect(r.rows[1]?.data).toMatchObject({
        status: '未対応',
        plannedHours: null,
        actualHours: null,
        actualEndAt: null,
        plannedEndDate: '2026-09-30',
      });
      expect(r.rows[2]?.data).toMatchObject({ plannedHours: '2.00', actualHours: null });
      expect(r.rows[3]?.data).toMatchObject({ plannedHours: null, actualHours: '1.25' });
      // 予実差異（読み飛ばす列）は取り込まない。
      expect(JSON.stringify(r.rows[0]?.data)).not.toContain('-0.5');
    });
  }

  it('確認画面の集計：新しいプロジェクト・区分（既存の区分は含まない）・一致した担当者', () => {
    const r = okResult(validateCsv(utf8Bom(csv(rows)), refs()));
    expect(r.summary.newProjects).toEqual([
      { name: 'A案件', categoryName: '新規開発', taskCount: 2 },
      { name: 'B案件', categoryName: '保守運用', taskCount: 2 },
    ]);
    expect(r.summary.newCategories).toEqual([]);
    expect(r.summary.existingProjects).toEqual([]);
    expect(r.summary.unmatchedAssignees).toEqual([]);
    expect(r.summary.matchedAssignees).toEqual([
      {
        userId: 'u-yamada',
        normalizedName: '山田太郎',
        displayName: '山田太郎',
        projectNames: ['A案件'],
      },
    ]);
    expect(r.unknownColumns).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
});

describe('見出し行・列の判別', () => {
  const base = row13({ 'No.': '1', 案件区分: '新規開発', 案件名: 'A', タスク: 'T' });

  it('見出しより上の行は読み飛ばし、行番号は先頭からのレコード番号', () => {
    const r = okResult(
      validateCsv(utf8(csv([['タスク一覧'], ['作成日', '2026/9/1'], HEADER13, base])), refs()),
    );
    expect(r.rows[0]?.rowNo).toBe(4);
  });

  it('列の順序は問わず、別名（No・予定工数・実工数・予実差異工数）も使える。知らない見出しは unknownColumns', () => {
    const header = ['タスク', '案件名', '案件区分', 'No', '予定工数', '備考', '実工数', '備考', ''];
    const r = okResult(
      validateCsv(
        utf8(csv([header, ['T', 'A', '新規開発', '1', '3', 'x', '4', 'y', 'z']])),
        refs(),
      ),
    );
    expect(r.rows[0]?.data).toMatchObject({
      name: 'T',
      project: 'A',
      category: '新規開発',
      plannedHours: '3.00',
      actualHours: '4.00',
    });
    expect(r.unknownColumns).toEqual(['備考']); // 重複は 1 つ。空の見出しは数えない
  });

  it('14〜20 列目（工程・予定開始日・進捗率・メモ・タスク ID・最終更新者・最終更新日時）も受け、読み飛ばす列は無視', () => {
    const header = CSV_COLUMNS.map((c) => c.header);
    const values: Record<string, string> = {
      'No.': '9',
      案件区分: '新規開発',
      案件名: 'A',
      タスク: 'T',
      工程: '設計',
      予定開始日: '2026-09-01',
      予定納期: '2026-09-30',
      進捗率: '40',
      メモ: '1行目\n2行目',
      タスクID: 'ignored',
      最終更新者: '=ignored',
      最終更新日時: 'ignored',
    };
    const r = okResult(
      validateCsv(utf8(csv([header, header.map((h) => values[h] ?? '')])), refs()),
    );
    expect(r.rows[0]?.data).toMatchObject({
      process: '設計',
      plannedStartDate: '2026-09-01',
      plannedEndDate: '2026-09-30',
      progress: 40,
      memo: '1行目\n2行目',
    });
    expect(r.summary.newProcesses).toEqual([{ projectName: 'A', name: '設計' }]);
  });

  it('見出し行がない → CSV_HEADER_NOT_FOUND（行なし）', () => {
    const e = errorsOf(
      validateCsv(
        utf8(
          csv([
            ['a', 'b'],
            ['1', '2'],
          ]),
        ),
        refs(),
      ),
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ row: null, code: 'CSV_HEADER_NOT_FOUND' });
    expect(e[0]?.message).toContain('見出し行');
    // 区切りがタブの CSV も見出しとして見つからない。
    expect(errorsOf(validateCsv(utf8('案件名\tタスク\r\nA\tT\r\n'), refs()))[0]?.code).toBe(
      'CSV_HEADER_NOT_FOUND',
    );
    // 見出しを探す範囲（先頭 100 レコード）の外は見つけない。
    const many = Array.from({ length: CSV_LIMITS.maxHeaderSearchRecords }, () => ['x']);
    expect(errorsOf(validateCsv(utf8(csv([...many, HEADER13])), refs()))[0]?.code).toBe(
      'CSV_HEADER_NOT_FOUND',
    );
  });

  it('空のファイル → CSV_HEADER_NOT_FOUND', () => {
    expect(errorsOf(validateCsv(new Uint8Array(0), refs()))[0]?.code).toBe('CSV_HEADER_NOT_FOUND');
  });

  it('案件区分の見出しがない → CSV_REQUIRED_COLUMN_MISSING', () => {
    const e = errorsOf(
      validateCsv(
        utf8(
          csv([
            ['案件名', 'タスク'],
            ['A', 'T'],
          ]),
        ),
        refs(),
      ),
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ row: null, code: 'CSV_REQUIRED_COLUMN_MISSING' });
  });

  it('同じ見出しの列が複数 → CSV_DUPLICATE_COLUMN（別名どうしも同じ列）', () => {
    const e = errorsOf(
      validateCsv(
        utf8(
          csv([
            ['案件区分', '案件名', 'タスク', 'タスク'],
            ['新規開発', 'A', 'T', 'U'],
          ]),
        ),
        refs(),
      ),
    );
    expect(e[0]).toMatchObject({ row: null, code: 'CSV_DUPLICATE_COLUMN', field: 'タスク' });
    const e2 = errorsOf(
      validateCsv(
        utf8(
          csv([
            ['案件区分', '案件名', 'タスク', '予定工数(h)', '予定工数'],
            ['新規開発', 'A', 'T', '1', '2'],
          ]),
        ),
        refs(),
      ),
    );
    expect(e2[0]?.code).toBe('CSV_DUPLICATE_COLUMN');
  });

  it('見出しより右の列に値がある行 → CSV_ROW_COLUMN_COUNT。空のセルだけの余分な列は許す', () => {
    const rows = [
      HEADER13,
      [...base, ''], // 余分な空の列
      [...row13({ 'No.': '2', 案件区分: '新規開発', 案件名: 'A', タスク: 'U' }), 'はみ出し'],
    ];
    const e = errorsOf(validateCsv(utf8(csv(rows)), refs()));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ row: 3, no: '2', code: 'CSV_ROW_COLUMN_COUNT' });
  });

  it('引用符が閉じていない → CSV_MALFORMED', () => {
    const e = errorsOf(validateCsv(utf8('案件区分,案件名,タスク\r\n新規開発,A,"T\r\n'), refs()));
    expect(e[0]?.code).toBe('CSV_MALFORMED');
  });

  it('Excel のファイル・文字コード不明', () => {
    expect(
      errorsOf(validateCsv(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), refs()))[0]?.code,
    ).toBe('CSV_FILE_TYPE_UNSUPPORTED');
    expect(errorsOf(validateCsv(Buffer.from([0x81, 0x20, 0x41]), refs()))[0]?.code).toBe(
      'CSV_FILE_UNREADABLE',
    );
  });
});

describe('行数の上限・空行・記入例', () => {
  const header = ['案件区分', '案件名', 'タスク'];
  const dataRow = (i: number): string[] => ['新規開発', 'A', `T${i}`];

  it('データ行 5,000 行ちょうどは受ける。5,001 行は CSV_TOO_MANY_ROWS（行なし）', () => {
    const ok = Array.from({ length: CSV_LIMITS.maxDataRows }, (_, i) => dataRow(i));
    expect(okResult(validateCsv(utf8(csv([header, ...ok])), refs())).rows).toHaveLength(5_000);
    const over = [...ok, dataRow(5_000)];
    const e = errorsOf(validateCsv(utf8(csv([header, ...over])), refs()));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ row: null, code: 'CSV_TOO_MANY_ROWS' });
  });

  it('上限には空行・記入例も数える', () => {
    const blanks = Array.from({ length: CSV_LIMITS.maxDataRows }, () => ['', '', '']);
    const e = errorsOf(validateCsv(utf8(csv([header, ...blanks, dataRow(1)])), refs()));
    expect(e[0]?.code).toBe('CSV_TOO_MANY_ROWS');
  });

  it('全列が空の行・No. だけの行・計算列だけの行は読み飛ばす（行数に数えない）', () => {
    const rows = [HEADER13, row13(), row13({ 'No.': '5' }), row13({ '予実差異工数(h)': '0' })];
    rows.push(row13({ 'No.': '6', 案件区分: '新規開発', 案件名: 'A', タスク: 'T' }));
    const r = okResult(validateCsv(utf8(csv(rows)), refs()));
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]?.rowNo).toBe(5); // 空行も 1 レコードに数える（Excel の行番号）
  });

  it('記入例：No. が 0 で、案件名が（記入例）または (記入例) で始まる行だけ。No. が 0 でない・案件名が違えば除外しない', () => {
    const rows = [
      HEADER13,
      row13({ 'No.': '0', 案件区分: '新規開発', 案件名: '(記入例)A', タスク: 'x' }),
      row13({ 'No.': '0', 案件区分: '新規開発', 案件名: '（記入例）B', タスク: 'x' }),
      row13({ 'No.': '１', 案件区分: '新規開発', 案件名: '（記入例）C', タスク: 'x' }),
      row13({ 'No.': '0', 案件区分: '新規開発', 案件名: '記入例D', タスク: 'x' }),
    ];
    const r = okResult(validateCsv(utf8(csv(rows)), refs()));
    expect(r.excludedExampleRows).toBe(2);
    expect(r.rows.map((x) => x.data.project)).toEqual(['（記入例）C', '記入例D']);
  });
});

describe('値の検査（全件を集める。REQ-049）', () => {
  const header = HEADER13;
  const good = (v: Partial<Record<string, string>> = {}): string[] =>
    row13({ 'No.': '1', 案件区分: '新規開発', 案件名: 'A', タスク: 'T', ...v });

  it('1 件でも誤りがあれば失敗し、すべての誤りを行ごとに返す（行・No.・項目・値・コード・文言）', () => {
    const rows = [
      header,
      good({ 'No.': '1', 予定納期: '9/30' }),
      good({ 'No.': '2', 予定納期: '2026/13/40', '予定工数(h)': 'abc' }),
      good({ 'No.': '3', '実工数(h)': '1000' }),
      good({ 'No.': '4', 進捗ステータス: '存在しない状態' }),
      good({ 'No.': '5', 開始日時: '2026/9/15 10:00', 終了日時: '2026/9/15 9:00' }),
      good({ 'No.': '6', 案件区分: '', 案件名: '' }),
    ];
    const e = errorsOf(validateCsv(utf8(csv(rows)), refs()));
    const brief = e.map((x) => `${x.row}:${x.no}:${x.field}:${x.code}`);
    expect(brief).toEqual([
      '2:1:予定納期:DATE_NO_YEAR',
      '3:2:予定納期:DATE_INVALID',
      '3:2:予定工数(h):HOURS_INVALID',
      '4:3:実工数(h):HOURS_RANGE',
      '5:4:進捗ステータス:STATUS_UNKNOWN',
      '6:5:終了日時:DATETIME_ORDER',
      '7:6:案件区分:REQUIRED',
      '7:6:案件名:REQUIRED',
    ]);
    // 文言：「{row}行目（No.{no}）：{項目}{理由}」、直し方、元の値。
    expect(e[0]?.message).toBe(
      '2行目（No.1）：予定納期に年がありません。Excel の日付セルの表示形式を年を含む形に変えて保存し直してください',
    );
    expect(e[0]?.value).toBe('9/30');
    expect(e[0]?.hint).toContain('日付セル');
    expect(e[4]?.message).toContain('設定済み：未対応、対応中、対応済み、確認済み、完了');
  });

  it('文字数の境界：案件区分 50・案件名 100・タスク 100・工程 100・担当者 100・メモ 2,000（超えたら TOO_LONG）', () => {
    const limitOk = good({
      案件区分: 'あ'.repeat(MAX_LENGTH.categoryName),
      案件名: 'い'.repeat(MAX_LENGTH.projectName),
      タスク: 'う'.repeat(MAX_LENGTH.taskName),
      予定担当者: 'え'.repeat(100),
    });
    expect(okResult(validateCsv(utf8(csv([header, limitOk])), refs())).rows).toHaveLength(1);
    const over = good({
      案件区分: 'あ'.repeat(MAX_LENGTH.categoryName + 1),
      案件名: 'い'.repeat(MAX_LENGTH.projectName + 1),
      タスク: 'う'.repeat(MAX_LENGTH.taskName + 1),
      予定担当者: 'え'.repeat(101),
    });
    const codes = errorsOf(validateCsv(utf8(csv([header, over])), refs())).map(
      (x) => `${x.field}:${x.code}`,
    );
    expect(codes).toEqual([
      '案件区分:TOO_LONG',
      '案件名:TOO_LONG',
      'タスク:TOO_LONG',
      '予定担当者:TOO_LONG',
    ]);
    // 文字数はコードポイント（絵文字は 1 文字）。
    const emoji = good({ タスク: '😀'.repeat(MAX_LENGTH.taskName) });
    expect(okResult(validateCsv(utf8(csv([header, emoji])), refs())).rows).toHaveLength(1);
  });

  it('メモ：2,000 文字は受け、2,001 文字は TOO_LONG', () => {
    const h = [...header, 'メモ'];
    const make = (memo: string): string[] => [...good(), memo];
    expect(
      okResult(validateCsv(utf8(csv([h, make('あ'.repeat(2_000))])), refs())).rows,
    ).toHaveLength(1);
    expect(errorsOf(validateCsv(utf8(csv([h, make('あ'.repeat(2_001))])), refs()))[0]?.code).toBe(
      'TOO_LONG',
    );
  });

  it('進捗率：0〜100 の整数、空は 0。予定開始日 > 予定納期は DATE_ORDER（項目は予定納期）', () => {
    const h = [...header, '予定開始日', '進捗率'];
    const r = okResult(validateCsv(utf8(csv([h, [...good(), '', '100']])), refs()));
    expect(r.rows[0]?.data.progress).toBe(100);
    expect(
      okResult(validateCsv(utf8(csv([h, [...good(), '', '']])), refs())).rows[0]?.data.progress,
    ).toBe(0);
    expect(errorsOf(validateCsv(utf8(csv([h, [...good(), '', '101']])), refs()))[0]?.code).toBe(
      'PROGRESS_INVALID',
    );
    const order = errorsOf(
      validateCsv(utf8(csv([h, [...good({ 予定納期: '2026/9/1' }), '2026/9/2', '']])), refs()),
    );
    expect(order[0]).toMatchObject({ code: 'DATE_ORDER', field: '予定納期' });
    // 同じ日は受ける。
    expect(
      okResult(
        validateCsv(utf8(csv([h, [...good({ 予定納期: '2026/9/2' }), '2026/9/2', '']])), refs()),
      ).rows,
    ).toHaveLength(1);
  });

  it('文字の検査：1 行の列は改行・制御文字・不可視文字・双方向の制御を拒否し、メモは改行を許す（TEXT_INVALID_CHAR）', () => {
    const h = [...header, 'メモ'];
    const bad = (v: Partial<Record<string, string>>, memo = ''): string[] => [...good(v), memo];
    const codes = (rows: string[][]): string[] =>
      errorsOf(validateCsv(utf8(csv([h, ...rows])), refs())).map((x) => `${x.field}:${x.code}`);
    expect(codes([bad({ タスク: '1行目\n2行目' })])).toEqual(['タスク:TEXT_INVALID_CHAR']);
    expect(codes([bad({ タスク: `見え${ZWSP}ない` })])).toEqual(['タスク:TEXT_INVALID_CHAR']);
    expect(codes([bad({ 案件名: `A${RLO}B` })])).toEqual(['案件名:TEXT_INVALID_CHAR']);
    expect(codes([bad({ 予定担当者: '山田\n太郎' })])).toEqual(['予定担当者:TEXT_INVALID_CHAR']);
    expect(codes([bad({ 進捗ステータス: '未対応\n' + '1' })])).toEqual([
      '進捗ステータス:TEXT_INVALID_CHAR',
    ]);
    expect(codes([bad({}, `a${RLO}b`)])).toEqual(['メモ:TEXT_INVALID_CHAR']);
    expect(codes([bad({}, 'a\u0007b')])).toEqual(['メモ:TEXT_INVALID_CHAR']);
    // メモの改行は LF のまま受ける。ZWSP は複数行の集合では拒否しない（画面・API と同じ集合）。
    const r = okResult(validateCsv(utf8(csv([h, bad({}, `1行目\r\n2行目${ZWSP}`)])), refs()));
    expect(r.rows[0]?.data.memo).toBe(`1行目\n2行目${ZWSP}`);
  });

  it('値を変えて取り込まない：禁止文字の行は、その行だけでなく全体を失敗にする', () => {
    const e = errorsOf(
      validateCsv(utf8(csv([header, good(), good({ 'No.': '2', タスク: `x${ZWSP}` })])), refs()),
    );
    expect(e).toHaveLength(1);
    expect(e[0]?.row).toBe(3);
  });

  it('エラーの値は先頭 100 文字だけ', () => {
    const long = 'x'.repeat(300);
    const e = errorsOf(validateCsv(utf8(csv([header, good({ 予定納期: long })])), refs()));
    expect(Array.from(e[0]?.value ?? '')).toHaveLength(100);
  });

  it('エラーが多いときは上限（5,000 件）までを返し、totalErrors に総数を示す', () => {
    const rows = Array.from({ length: 4_000 }, (_, i) =>
      good({ 'No.': String(i), 予定納期: 'x', '予定工数(h)': 'y' }),
    );
    const r = validateCsv(utf8(csv([header, ...rows])), refs());
    if (r.ok) throw new Error('失敗のはず');
    expect(r.totalErrors).toBe(8_000);
    expect(r.errors).toHaveLength(CSV_LIMITS.maxReportedErrors);
  });
});

describe('プロジェクト・区分・工程・担当者（確認画面の集計と食い違いの検査）', () => {
  const h = ['案件区分', '案件名', 'タスク', '工程', '予定担当者', '実担当者'];

  it('既存のプロジェクト（前後の空白を除いた完全一致）はそのプロジェクト。新しい区分・工程だけが「新しく作る」', () => {
    const r = okResult(
      validateCsv(
        utf8(
          csv([
            h,
            ['新規開発', ' 既存プロジェクト ', 'T1', '設計', '', ''],
            ['新規開発', '既存プロジェクト', 'T2', '実装', '', ''],
            ['改善提案', '新A', 'T3', '設計', '', ''],
            ['改善提案', '新A', 'T4', '設計', '', ''],
          ]),
        ),
        refs(),
      ),
    );
    expect(r.summary.existingProjects).toEqual([
      { id: 'p-existing', name: '既存プロジェクト', taskCount: 2 },
    ]);
    expect(r.summary.newProjects).toEqual([
      { name: '新A', categoryName: '改善提案', taskCount: 2 },
    ]);
    expect(r.summary.newCategories).toEqual(['改善提案']);
    // 既存の工程「設計」は新規でない。「実装」と、新しいプロジェクトの「設計」は新規。
    expect(r.summary.newProcesses).toEqual([
      { projectName: '既存プロジェクト', name: '実装' },
      { projectName: '新A', name: '設計' },
    ]);
  });

  it('担当者名：有効な利用者の表示名（NFKC・空白除去後）と一致すれば自動で対応づけ、一致しない名前は件数つき', () => {
    const r = okResult(
      validateCsv(
        utf8(
          csv([
            h,
            ['新規開発', 'A', 'T1', '', '山田太郎', '担当者Z'],
            ['新規開発', 'A', 'T2', '', '担当者Z', '担当者Z'],
            ['新規開発', 'B', 'T3', '', ' 佐藤花子 ', '無効な人'],
          ]),
        ),
        refs(),
      ),
    );
    expect(r.summary.unmatchedAssignees).toEqual([
      { sourceName: '担当者Z', plannedRowCount: 1, actualRowCount: 2, projectNames: ['A'] },
      { sourceName: '無効な人', plannedRowCount: 0, actualRowCount: 1, projectNames: ['B'] },
    ]);
    expect(r.summary.matchedAssignees).toEqual([
      {
        userId: 'u-yamada',
        normalizedName: '山田太郎',
        displayName: '山田太郎',
        projectNames: ['A'],
      },
      {
        userId: 'u-sato',
        normalizedName: '佐藤花子',
        displayName: '佐藤花子',
        projectNames: ['B'],
      },
    ]);
  });

  it('無効・匿名化済みの利用者は一致とみなさない（呼び出し側が有効な利用者だけを渡す）', () => {
    const r = okResult(
      validateCsv(
        utf8(csv([h, ['新規開発', 'A', 'T', '', '山田太郎', '']])),
        refs({ users: new Map() }),
      ),
    );
    expect(r.summary.unmatchedAssignees[0]?.sourceName).toBe('山田太郎');
  });

  it('同じ案件名で案件区分が違う行（ファイル内）→ PROJECT_CATEGORY_CONFLICT', () => {
    const e = errorsOf(
      validateCsv(
        utf8(csv([h, ['新規開発', 'A', 'T1', '', '', ''], ['保守運用', 'A', 'T2', '', '', '']])),
        refs(),
      ),
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ row: 3, code: 'PROJECT_CATEGORY_CONFLICT', field: '案件区分' });
    expect(e[0]?.message).toContain('2行目は「新規開発」／3行目は「保守運用」');
  });

  it('既存のプロジェクトと案件区分が違う → PROJECT_CATEGORY_CONFLICT（既存の区分を示す）', () => {
    const e = errorsOf(
      validateCsv(utf8(csv([h, ['保守運用', '既存プロジェクト', 'T', '', '', '']])), refs()),
    );
    expect(e[0]?.code).toBe('PROJECT_CATEGORY_CONFLICT');
    expect(e[0]?.message).toContain('既存のプロジェクトの区分は「新規開発」');
  });

  it('アーカイブ中のプロジェクトへは取り込めない → PROJECT_ARCHIVED_TARGET', () => {
    const e = errorsOf(
      validateCsv(utf8(csv([h, ['保守運用', '古いプロジェクト', 'T', '', '', '']])), refs()),
    );
    expect(e[0]).toMatchObject({ code: 'PROJECT_ARCHIVED_TARGET', field: '案件名' });
  });

  it('他の項目の誤りがあっても、プロジェクトと区分の組の食い違いも一緒に報告する', () => {
    const e = errorsOf(
      validateCsv(
        utf8(
          csv([
            [...h, '予定納期'],
            ['新規開発', 'A', 'T1', '', '', '', 'x'],
            ['保守運用', 'A', 'T2', '', '', '', ''],
          ]),
        ),
        refs(),
      ),
    );
    expect(e.map((x) => `${x.row}:${x.code}`)).toEqual([
      '2:DATE_INVALID',
      '3:PROJECT_CATEGORY_CONFLICT',
    ]);
  });
});

describe('CSV インジェクション対策の取り込み側（外部由来の値は拒否せず保存する。NFR-021・DES-064）', () => {
  const h = ['案件区分', '案件名', 'タスク', 'メモ'];

  it('=・+・-・@ で始まる値（Excel の既存データ「- 保留」など）はそのまま保存する。警告 FORMULA_LIKE_VALUES', () => {
    const r = okResult(
      validateCsv(
        utf8(
          csv([
            h,
            ['新規開発', '=案件', '- 保留', '+α 対応'],
            ['新規開発', '=案件', '@担当', '普通'],
          ]),
        ),
        refs(),
      ),
    );
    expect(r.rows[0]?.data).toMatchObject({ project: '=案件', name: '- 保留', memo: '+α 対応' });
    expect(r.rows[1]?.data.name).toBe('@担当');
    const w = r.warnings.find((x) => x.code === 'FORMULA_LIKE_VALUES');
    expect(w?.count).toBe(5);
    expect(r.warnings.find((x) => x.code === 'LEADING_APOSTROPHE_REMOVED')).toBeUndefined();
  });

  it("先頭の ' を外す（U）：'=x → =x、''=x → '=x。件数を LEADING_APOSTROPHE_REMOVED で示す（黙って変えない）", () => {
    const r = okResult(validateCsv(utf8(csv([h, ['新規開発', "'=1+1", "''=x", "'abc"]])), refs()));
    expect(r.rows[0]?.data).toMatchObject({ project: '=1+1', name: "'=x", memo: "'abc" });
    expect(r.warnings.find((x) => x.code === 'LEADING_APOSTROPHE_REMOVED')?.count).toBe(2);
  });

  it('出力（E）した CSV をそのまま取り込むと、全項目が出力元と一致する（往復。REQ-051・NFR-021）', () => {
    const values = [
      '=HYPERLINK("http://example.invalid")',
      "'=x",
      "''=x",
      '-保留',
      '+α',
      '@x',
      `${ZWSP}=1`,
      'a=b',
      '普通',
    ];
    const lines = values.map((v) =>
      csvDataLine({
        category: '新規開発',
        project: `P${values.indexOf(v)}`,
        task: v === `${ZWSP}=1` ? 'zw' : v,
        status: '未対応',
        process: '',
        memo: `メモ:${v}\n2行目`,
      }),
    );
    const text = csvHeaderLine() + lines.join('');
    const r = okResult(validateCsv(utf8Bom(text), refs()));
    r.rows.forEach((row, i) => {
      const v = values[i] ?? '';
      expect(row.data.name).toBe(v === `${ZWSP}=1` ? 'zw' : v);
      expect(row.data.memo).toBe(`メモ:${v}\n2行目`);
    });
    // E の結果は、危険な先頭文字で始まる文字列の列がない。
    expect(escapeCsvText('=1')).toBe("'=1");
  });
});

describe('大きな入力・列の数・時間の上限（SEC-097。5MB の入力が決まった時間内に決まったエラーで返る）', () => {
  const FIVE_MB = 5 * 1024 * 1024;
  const limitMs = CSV_LIMITS.parseTimeLimitMs;
  const codeOf = (r: ValidationResult): string | undefined => errorsOf(r)[0]?.code;
  const timed = (fn: () => ValidationResult): { r: ValidationResult; ms: number } => {
    const started = Date.now();
    const r = fn();
    return { r, ms: Date.now() - started };
  };

  it('5MB のコンマだけの 1 行 → CSV_TOO_MANY_COLUMNS（10 秒以内）', () => {
    const { r, ms } = timed(() => validateCsv(utf8(`${','.repeat(FIVE_MB - 2)}\r\n`), refs()));
    expect(codeOf(r)).toBe('CSV_TOO_MANY_COLUMNS');
    expect(errorsOf(r)[0]?.row).toBe(1);
    expect(errorsOf(r)[0]?.message).toContain('200');
    expect(ms).toBeLessThan(limitMs);
  });

  it('コンマだけの 100 行（約 4.8MB。レビューで 29 秒かかった形）→ CSV_TOO_MANY_COLUMNS（10 秒以内）', () => {
    const line = `${','.repeat(Math.floor(FIVE_MB / 100) - 2)}\r\n`;
    const { r, ms } = timed(() => validateCsv(utf8(line.repeat(100)), refs()));
    expect(codeOf(r)).toBe('CSV_TOO_MANY_COLUMNS');
    expect(ms).toBeLessThan(limitMs);
  });

  it('知らない見出しが約 70 万個ある 5MB の見出し行（レビューで数十分と見込まれた形）→ CSV_TOO_MANY_COLUMNS（10 秒以内）', () => {
    const names = Array.from({ length: 700_000 }, (_, i) => `h${i}`).join(',');
    const { r, ms } = timed(() => validateCsv(utf8(`${names}\r\n`), refs()));
    expect(codeOf(r)).toBe('CSV_TOO_MANY_COLUMNS');
    expect(ms).toBeLessThan(limitMs);
  });

  it('列の数がちょうど上限の見出し行は受ける（知らない見出しは 50 件までを保存し、残りは件数だけ）', () => {
    const unknown = Array.from({ length: CSV_LIMITS.maxColumns - 3 }, (_, i) => `列${i}`);
    const header = ['案件区分', '案件名', 'タスク', ...unknown];
    const { r, ms } = timed(() => validateCsv(utf8(csv([header, ['新規開発', 'A', 'T']])), refs()));
    const ok = okResult(r);
    expect(ok.unknownColumns).toHaveLength(CSV_LIMITS.maxUnknownColumns);
    expect(ok.unknownColumns[0]).toBe('列0');
    expect(ok.unknownColumnCount).toBe(unknown.length); // 載せきれなかった分も、総数には数える
    expect(ms).toBeLessThan(limitMs);
    // 1 列多いと断る。
    const over = [...header, 'extra'];
    expect(codeOf(validateCsv(utf8(csv([over, ['新規開発', 'A', 'T']])), refs()))).toBe(
      'CSV_TOO_MANY_COLUMNS',
    );
  });

  it('5MB の 1 セル（見出しになりえない）→ CSV_HEADER_NOT_FOUND（10 秒以内）', () => {
    const { r, ms } = timed(() =>
      validateCsv(utf8(`${'あ'.repeat(FIVE_MB / 3 - 10)}\r\n`), refs()),
    );
    expect(codeOf(r)).toBe('CSV_HEADER_NOT_FOUND');
    expect(ms).toBeLessThan(limitMs);
  });

  it('5MB の 1 セルがメモにある行 → TOO_LONG の行エラー（値は先頭 100 文字だけ。10 秒以内）', () => {
    const header = ['案件区分', '案件名', 'タスク', 'メモ'];
    const { r, ms } = timed(() =>
      validateCsv(utf8(csv([header, ['新規開発', 'A', 'T', 'x'.repeat(FIVE_MB - 100)]])), refs()),
    );
    const e = errorsOf(r);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ row: 2, code: 'TOO_LONG', field: 'メモ' });
    expect(Array.from(e[0]?.value ?? '')).toHaveLength(100);
    expect(ms).toBeLessThan(limitMs);
  });

  it('5MB の 1 セルが見出しの位置にある（NFKC の対象が巨大）→ 知らない見出しとして 100 文字に切って扱う', () => {
    const header = ['案件区分', '案件名', 'タスク', 'あ'.repeat(FIVE_MB / 3 - 100)];
    const { r, ms } = timed(() => validateCsv(utf8(csv([header, ['新規開発', 'A', 'T']])), refs()));
    const ok = okResult(r);
    expect(ok.unknownColumns).toEqual(['あ'.repeat(CSV_LIMITS.maxUnknownColumnLength)]);
    expect(ms).toBeLessThan(limitMs);
  });

  it('時間の判定は処理の途中でも行う：データ行の途中で超えたら CSV_TIMEOUT（now を進めて確かめる）', () => {
    const header = ['案件区分', '案件名', 'タスク'];
    const body = Array.from({ length: 450 }, (_, i) => ['新規開発', 'A', `T${i}`]);
    // now の呼び出し：①開始 ②解析の後 ③データ行 0 行目 → ここまでは進めない。④データ行 100 行目の判定から超過にする。
    let calls = 0;
    const now = (): number => {
      calls += 1;
      return calls <= 3 ? 0 : limitMs + 1;
    };
    const r = validateCsv(utf8(csv([header, ...body])), refs(), { now });
    expect(calls).toBe(4);
    expect(codeOf(r)).toBe('CSV_TIMEOUT');
    expect(errorsOf(r)[0]?.message).toContain('時間がかかりすぎ');
  });

  it('解析の後で時間を超えていたら CSV_TIMEOUT', () => {
    let calls = 0;
    const now = (): number => {
      calls += 1;
      return calls === 1 ? 0 : limitMs + 1;
    };
    const r = validateCsv(
      utf8(
        csv([
          ['案件区分', '案件名', 'タスク'],
          ['新規開発', 'A', 'T'],
        ]),
      ),
      refs(),
      { now },
    );
    expect(codeOf(r)).toBe('CSV_TIMEOUT');
  });

  it('timeLimitMs を短くすると、その時間で判定する（作業用スレッドの中の途中判定に渡す値）', () => {
    let t = 0;
    const now = (): number => (t += 5);
    const r = validateCsv(
      utf8(
        csv([
          ['案件区分', '案件名', 'タスク'],
          ['新規開発', 'A', 'T'],
        ]),
      ),
      refs(),
      { now, timeLimitMs: 1 },
    );
    expect(codeOf(r)).toBe('CSV_TIMEOUT');
  });
});

describe('見出し行の知らない列（SEC-097 ②・SEC-100）', () => {
  const row = ['新規開発', 'A', 'T'];
  const unknownOf = (extra: string[]): { names: string[]; count: number } => {
    const r = okResult(
      validateCsv(utf8(csv([['案件区分', '案件名', 'タスク', ...extra], [...row]])), refs()),
    );
    return { names: r.unknownColumns, count: r.unknownColumnCount };
  };
  const FFFD = ch(0xfffd);

  it('重複は 1 つ（Set で判定）。空の見出しは数えない', () => {
    expect(unknownOf(['備考', '備考', '', ' ', '備考 ', '別'])).toEqual({
      names: ['備考', '別'],
      count: 2,
    });
  });

  it('1 件 100 文字（コードポイント）に切る。同じ先頭 100 文字の名前は 1 つにまとまる', () => {
    const base = 'あ'.repeat(100);
    expect(unknownOf([`${base}い`, `${base}う`, '𠮷'.repeat(150)])).toEqual({
      names: [base, '𠮷'.repeat(100)],
      count: 2,
    });
  });

  it('文字の向きを変える記号・見えない文字・改行は U+FFFD に置き換えて示す（取り込む値ではなく表示用）', () => {
    expect(unknownOf([`ok${RLO}ng`, `ok${ZWSP}ng`, 'a\nb', '普通'])).toEqual({
      names: [`ok${FFFD}ng`, `a${FFFD}b`, '普通'], // 2 つめ（ZWSP）は 1 つめと同じ置き換え後の名前で、重複として除く
      count: 3,
    });
  });

  it('__proto__ など、オブジェクトのキーに使うと危ない名前も、Map と Set なのでそのまま通る', () => {
    expect(unknownOf(['__proto__', 'constructor']).names).toEqual(['__proto__', 'constructor']);
  });
});

describe('エラーの切り詰めは行番号の順（RV5-008）', () => {
  it('セルの誤りが 5,000 件を超えても、前のほうの行のプロジェクトの誤りが落ちない。総数・コードごとの数は全件', () => {
    const header = ['案件区分', '案件名', 'タスク', '予定納期', '予定工数(h)', '実工数(h)'];
    // 2 行目：既存のプロジェクト（区分は新規開発）に別の区分 → PROJECT_CATEGORY_CONFLICT（セルの検査の後に足される誤り）。
    const first = ['保守運用', '既存プロジェクト', 'T', '', '', ''];
    // 3 行目から：3 つのセルが誤り。2,000 行 × 3 = 6,000 件。
    const bad = Array.from({ length: 2_000 }, (_, i) => ['新規開発', 'A', `T${i}`, 'x', 'y', 'z']);
    const r = validateCsv(utf8(csv([header, first, ...bad])), refs());
    if (r.ok) throw new Error('エラーのはず');
    expect(r.totalErrors).toBe(6_001);
    expect(r.errors).toHaveLength(CSV_LIMITS.maxReportedErrors);
    expect(r.errors[0]).toMatchObject({ row: 2, code: 'PROJECT_CATEGORY_CONFLICT' });
    const rows = r.errors.map((e) => e.row ?? 0);
    expect(rows).toEqual([...rows].sort((a, b) => a - b));
    expect(r.codeCounts).toEqual({
      PROJECT_CATEGORY_CONFLICT: 1,
      DATE_INVALID: 2_000,
      HOURS_INVALID: 4_000,
    });
  });
});

describe('一致しない担当者名のまとめ方（RV5-016）', () => {
  it('全角・半角・前後と間の空白の違いは、NFKC をかけた名前で 1 つにまとめる', () => {
    const header = ['案件区分', '案件名', 'タスク', '予定担当者', '実担当者'];
    const r = okResult(
      validateCsv(
        utf8(
          csv([
            header,
            ['新規開発', 'A', 'T1', '担当者Ｚ', ''],
            ['新規開発', 'A', 'T2', '担当者Z', ' 担当者Z '],
            ['新規開発', 'A', 'T3', '山田　太郎', ''],
          ]),
        ),
        refs(),
      ),
    );
    expect(r.summary.unmatchedAssignees).toEqual([
      { sourceName: '担当者Z', plannedRowCount: 2, actualRowCount: 1, projectNames: ['A'] },
      { sourceName: '山田 太郎', plannedRowCount: 1, actualRowCount: 0, projectNames: ['A'] },
    ]);
    // 行のデータは元の名前のまま（メモへの追記は、それぞれの元の名前で行う）。
    expect(r.rows.map((x) => x.data.plannedAssignee)).toEqual([
      '担当者Ｚ',
      '担当者Z',
      '山田　太郎',
    ]);
  });
});
