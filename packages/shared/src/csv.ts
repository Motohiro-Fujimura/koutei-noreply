/**
 * CSV の出力・取り込みの共有部分（API 4.9・4.10・5章。DES-062〜064・066）。
 *  - 列の定義表（見出し・型。文字列の列は CSV インジェクション対策の対象になる）
 *  - 出力のエスケープ `E` と取り込みの逆変換 `U`（DES-064。1か所だけで定義し、出力・取り込みが同じものを使う。SEC-022）
 *  - 出力の1行・全体の組み立て（BOM・CRLF・すべての値を二重引用符で囲む）
 *  - 取り込み API の入出力のスキーマ
 * 画面とサーバーで共有する。
 */
import { z } from 'zod';
import type { FieldErrorCode } from './errors.js';
import { uuidSchema, versionSchema } from './schemas.js';
import { repeatableQuery, taskFilterShape, taskSortSchema } from './tasks.js';

const typeError = (iss: { input?: unknown }): FieldErrorCode =>
  iss.input === undefined ? 'REQUIRED' : 'INVALID_TYPE';

// ---- 上限（API 4.10・5.3） ----

export const CSV_LIMITS = {
  /** アップロードの上限（5MB）。 */
  maxBytes: 5 * 1024 * 1024,
  /** データ行の上限（空行・記入例を含む）。 */
  maxDataRows: 5_000,
  /** 見出し行を探す範囲（先頭からのレコード数）。それより上は説明などの読み飛ばし行とみなす。 */
  maxHeaderSearchRecords: 100,
  /** 解析・検査の時間の上限（10秒）。検査は別スレッドで動かし、超えたら強制的に止める（SEC-097）。 */
  parseTimeLimitMs: 10_000,
  /** 1行の列の数の上限（20列の定義に、空の列・知らない列の余裕を持たせた値。超えたら CSV_TOO_MANY_COLUMNS。SEC-097）。 */
  maxColumns: 200,
  /** 見出し行の「知らない列」を、取り込みの要約に保存する件数と1件の長さ（コードポイント）の上限（SEC-097・100）。 */
  maxUnknownColumns: 50,
  maxUnknownColumnLength: 100,
  /** 1回の応答に載せる行ごとのエラーの上限（全件を返す設計だが、最悪の場合の応答の大きさを抑える）。 */
  maxReportedErrors: 5_000,
  /** 取り込みの一時データの保持時間（24時間）。 */
  retentionHours: 24,
} as const;

// ---- 列の定義表（API 5.1） ----

/**
 * 文字列（text）の列は、出力で `E` を必ず通す（利用者が入力した文字列が入るため）。
 * 型付き（typed）の列は、サーバーが型から生成する固定の形式（整数・小数・日付・日時・UUID）で、利用者の文字列を含まない。
 * 列を足すときは、この表に kind を宣言する（付け忘れで無害化が漏れないように）。
 */
export const CSV_COLUMNS = [
  { key: 'no', header: 'No.', kind: 'typed', aliases: ['No'] },
  { key: 'category', header: '案件区分', kind: 'text' },
  { key: 'project', header: '案件名', kind: 'text' },
  { key: 'task', header: 'タスク', kind: 'text' },
  { key: 'status', header: '進捗ステータス', kind: 'text' },
  { key: 'plannedEndDate', header: '予定納期', kind: 'typed' },
  { key: 'plannedHours', header: '予定工数(h)', kind: 'typed', aliases: ['予定工数'] },
  { key: 'plannedAssignee', header: '予定担当者', kind: 'text' },
  { key: 'actualAssignee', header: '実担当者', kind: 'text' },
  { key: 'actualStartAt', header: '開始日時', kind: 'typed' },
  { key: 'actualEndAt', header: '終了日時', kind: 'typed' },
  { key: 'actualHours', header: '実工数(h)', kind: 'typed', aliases: ['実工数'] },
  { key: 'hoursVariance', header: '予実差異工数(h)', kind: 'typed', aliases: ['予実差異工数'] },
  { key: 'process', header: '工程', kind: 'text' },
  { key: 'plannedStartDate', header: '予定開始日', kind: 'typed' },
  { key: 'progress', header: '進捗率', kind: 'typed' },
  { key: 'memo', header: 'メモ', kind: 'text' },
  { key: 'taskId', header: 'タスクID', kind: 'typed' },
  { key: 'lastUpdatedBy', header: '最終更新者', kind: 'text' },
  { key: 'updatedAt', header: '最終更新日時', kind: 'typed' },
] as const satisfies readonly {
  key: string;
  header: string;
  kind: 'text' | 'typed';
  aliases?: readonly string[];
}[];

export type CsvColumn = (typeof CSV_COLUMNS)[number];
export type CsvColumnKey = CsvColumn['key'];
export type CsvColumnKind = CsvColumn['kind'];

/** 取り込みで値を使う列（読み飛ばす列は含まない：No.・予実差異・タスクID・最終更新者・最終更新日時）。 */
export const CSV_IMPORT_COLUMN_KEYS = [
  'category',
  'project',
  'task',
  'status',
  'plannedEndDate',
  'plannedHours',
  'plannedAssignee',
  'actualAssignee',
  'actualStartAt',
  'actualEndAt',
  'actualHours',
  'process',
  'plannedStartDate',
  'progress',
  'memo',
] as const satisfies readonly CsvColumnKey[];
export type CsvImportColumnKey = (typeof CSV_IMPORT_COLUMN_KEYS)[number];

/** 見出しの照合用の正規化（NFKC・前後の空白除去・英字は小文字。API 5.3）。 */
export function normalizeCsvHeader(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

/**
 * 正規化した見出し（別名を含む）→ 列。読み込むときに 1 回だけ作る（呼ぶたびに全列を正規化し直さない。SEC-097 ③）。
 * `Map` なので、`__proto__` などの名前も安全に引ける。
 */
const COLUMN_BY_HEADER: ReadonlyMap<string, CsvColumn> = new Map(
  CSV_COLUMNS.flatMap((c) =>
    [c.header, ...('aliases' in c ? c.aliases : [])].map(
      (h) => [normalizeCsvHeader(h), c] as const,
    ),
  ),
);

/** 見出しとして照合する文字数の上限。最も長い見出しでも十数文字で、これを超える値は NFKC をかけるまでもなく別物。 */
const HEADER_MATCH_MAX_LENGTH = 64;

/** 見出しの文字列から列を引く（別名を含む）。知らない見出しは undefined。 */
export function csvColumnForHeader(value: string): CsvColumn | undefined {
  // 5MB の 1 セルなどに NFKC をかけて時間を使わない（SEC-097）。空白は trim で先に落ちるので、長さは trim 後で見る。
  const trimmed = value.trim();
  if (trimmed.length > HEADER_MATCH_MAX_LENGTH) return undefined;
  return COLUMN_BY_HEADER.get(normalizeCsvHeader(trimmed));
}

// ---- CSV インジェクション対策 E・U（API 5.2.4。DES-064） ----

/**
 * 先頭に置かれうる空白類・見えない文字 W：Unicode の White_Space、U+200B〜200D、U+2060、U+FEFF。
 * 危険な先頭文字 T：`= + - @`、TAB、CR、全角の `＝ ＋ － ＠`、`−`（U+2212）（SEC-008）。
 * 保存前の値は trim 済みなので TAB・CR は実際には先頭に来ないが、多層の防御として残す。
 */
// 文字は番号で組み立てる（見えない文字・全角記号をソースに直接書くと、読めず、編集で壊れやすいため）。
const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
const W = String.raw`\p{White_Space}` + `${cp(0x200b)}-${cp(0x200d)}${cp(0x2060)}${cp(0xfeff)}`;
const T = String.raw`=+\-@\t\r` + cp(0xff1d, 0xff0b, 0xff0d, 0xff20, 0x2212);
/** `E` の対象：先頭に 0 個以上の `'`、0 個以上の W、そして T。 */
const FORMULA_LIKE = new RegExp(`^'*[${W}]*[${T}]`, 'u');
/** `U` の対象：`E` の結果の形（先頭に 1 個以上の `'`）。 */
const ESCAPED_FORMULA = new RegExp(`^'+[${W}]*[${T}]`, 'u');

/**
 * 出力のエスケープ E(v)（保存値 → CSV の文字列）。式として解釈されうる値の先頭に `'` を 1 つ付ける。
 * 先頭に `'` が並ぶ値も付ける（取り込みの U が元に戻せるように。`U(E(v)) = v`。API 5.2.4 (4)）。
 */
export function escapeCsvText(value: string): string {
  return FORMULA_LIKE.test(value) ? `'${value}` : value;
}

/** 取り込みの逆変換 U(s)（CSV の文字列 → 保存値）。`E` が付けた先頭の `'` を 1 つ外す。 */
export function unescapeCsvText(value: string): string {
  return ESCAPED_FORMULA.test(value) ? value.slice(1) : value;
}

/** 式として解釈されうる文字で始まるか（取り込みの確認画面の警告 FORMULA_LIKE_VALUES の数え方）。 */
export function isFormulaLike(value: string): boolean {
  return FORMULA_LIKE.test(value);
}

// ---- 出力の組み立て（API 4.9） ----

export const CSV_BOM = '\uFEFF';
export const CSV_EOL = '\r\n';

/** すべての値を二重引用符で囲む（`"` は `""`）。セルの中の改行は LF のまま。 */
function quoteCell(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/** 見出し行（BOM は含めない）。 */
export function csvHeaderLine(): string {
  return CSV_COLUMNS.map((c) => quoteCell(c.header)).join(',') + CSV_EOL;
}

/**
 * データ行 1 行（CRLF 付き）。値は列のキーで渡し、無いものは空にする。
 * 文字列の列はここで必ず E を通す。無害化を出力の共通関数 1 か所に集める（SEC-022）。
 */
export function csvDataLine(values: Partial<Record<CsvColumnKey, string>>): string {
  return (
    CSV_COLUMNS.map((c) => {
      const v = values[c.key] ?? '';
      return quoteCell(c.kind === 'text' ? escapeCsvText(v) : v);
    }).join(',') + CSV_EOL
  );
}

/** 出力のファイル名 `tasks-yyyymmdd-hhmm.csv`（日本時間）。 */
export function csvExportFileName(now: Date): string {
  const jst = new Date(now.getTime() + 9 * 3_600_000).toISOString(); // yyyy-mm-ddThh:mm:ss.sssZ
  return `tasks-${jst.slice(0, 10).replaceAll('-', '')}-${jst.slice(11, 16).replace(':', '')}.csv`;
}

/** #58 のクエリ：`GET /tasks` と同じ絞り込み・並べ替え。`limit`・`offset`・その他は受け付けない（UNKNOWN_FIELD）。 */
export const exportTasksQuerySchema = z.strictObject({
  ...taskFilterShape,
  statusId: repeatableQuery(uuidSchema, 10).optional(),
  sort: taskSortSchema.optional(),
});
export type ExportTasksQuery = z.infer<typeof exportTasksQuerySchema>;

// ---- 取り込みの行ごとのエラーコード（API 5.4） ----

export const CSV_ROW_ERROR_CODES = [
  'REQUIRED',
  'TOO_LONG',
  'DATE_INVALID',
  'DATE_NO_YEAR',
  'DATE_OUT_OF_RANGE',
  'DATE_ORDER',
  'DATETIME_INVALID',
  'DATETIME_ORDER',
  'HOURS_INVALID',
  'HOURS_RANGE',
  'HOURS_SCALE',
  'PROGRESS_INVALID',
  'STATUS_UNKNOWN',
  'PROJECT_CATEGORY_CONFLICT',
  'PROJECT_ARCHIVED_TARGET',
  'CSV_ROW_COLUMN_COUNT',
  'CSV_HEADER_NOT_FOUND',
  'CSV_REQUIRED_COLUMN_MISSING',
  'CSV_DUPLICATE_COLUMN',
  'CSV_FILE_UNREADABLE',
  'CSV_FILE_TYPE_UNSUPPORTED',
  'CSV_TOO_MANY_ROWS',
  'CSV_MALFORMED',
  'CSV_TIMEOUT',
  'CSV_TOO_MANY_COLUMNS',
  'TEXT_INVALID_CHAR',
  'IMPORT_MEMO_OVERFLOW',
  'IMPORT_MAPPING_INCOMPLETE',
] as const;
export type CsvRowErrorCode = (typeof CSV_ROW_ERROR_CODES)[number];

// ---- 取り込み API の入出力（API 4.10） ----

export const importStatusSchema = z.enum(['validated', 'committed', 'discarded']);

export const importWarningSchema = z.object({
  /** `DUPLICATE_FILE`・`LEADING_APOSTROPHE_REMOVED`・`FORMULA_LIKE_VALUES`。 */
  code: z.string(),
  message: z.string(),
  count: z.number().int().optional(),
});
export type ImportWarning = z.infer<typeof importWarningSchema>;

export const importCommitResultSchema = z.object({
  created: z.object({
    categories: z.number().int(),
    projects: z.number().int(),
    processes: z.number().int(),
    tasks: z.number().int(),
  }),
  addedMembers: z.number().int(),
  excludedExampleRows: z.number().int(),
  /** この取り込みで新しく作ったプロジェクト（画面が［タスクを見る］で名前から ID を引き直さずに済むように）。 */
  createdProjects: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type ImportCommitResult = z.infer<typeof importCommitResultSchema>;

/** 確認画面の内容（API 4.10 の ImportSummary）。確定済みは `result` に結果がつく。 */
export const importSummarySchema = z.object({
  id: z.string(),
  version: z.number().int(),
  status: importStatusSchema,
  fileName: z.string(),
  encoding: z.enum(['UTF-8', 'Shift_JIS']),
  totalRows: z.number().int(),
  excludedExampleRows: z.number().int(),
  /**
   * 見出し行の知らない列の名前（重複を除く。最大 50 件・1 件 100 文字まで。使えない文字は U+FFFD に置き換えた表示用の名前。
   * SEC-097・100）。
   */
  unknownColumns: z.array(z.string()),
  /** 読み飛ばした知らない見出しの総数（重複を除く）。`unknownColumns` の件数を超えるとき、画面は「ほか N 件」を添える。 */
  unknownColumnCount: z.number().int(),
  newProjects: z.array(
    z.object({ name: z.string(), categoryName: z.string(), taskCount: z.number().int() }),
  ),
  newCategories: z.array(z.string()),
  newProcesses: z.array(z.object({ projectName: z.string(), name: z.string() })),
  existingProjects: z.array(
    z.object({ id: z.string(), name: z.string(), taskCount: z.number().int() }),
  ),
  unmatchedAssignees: z.array(
    z.object({
      sourceName: z.string(),
      plannedRowCount: z.number().int(),
      actualRowCount: z.number().int(),
      mapping: z.object({ userId: z.string().nullable() }).optional(),
    }),
  ),
  membersToAdd: z.array(
    z.object({ userId: z.string(), displayName: z.string(), projectName: z.string() }),
  ),
  warnings: z.array(importWarningSchema),
  expiresAt: z.string(),
  result: importCommitResultSchema.optional(),
});
export type ImportSummary = z.infer<typeof importSummarySchema>;

/**
 * #61 の要求。`mappings` は対応づけの全体（送らなかった名前は未指定に戻る）。`userId` が null＝未設定
 * （元の名前をメモに残す。REQ-050）。
 */
export const assigneeMappingRequestSchema = z.strictObject({
  version: versionSchema,
  mappings: z
    .array(
      z.strictObject({
        sourceName: z.string({ error: typeError }).min(1, { error: 'REQUIRED' }),
        userId: uuidSchema.nullable(),
      }),
      { error: typeError },
    )
    .max(CSV_LIMITS.maxDataRows * 2, { error: 'TOO_LONG' }),
});
export type AssigneeMappingRequest = z.infer<typeof assigneeMappingRequestSchema>;

/** #62 の要求。 */
export const commitImportRequestSchema = z.strictObject({ version: versionSchema });
export type CommitImportRequest = z.infer<typeof commitImportRequestSchema>;

export const commitImportResponseSchema = importCommitResultSchema.extend({
  importId: z.string(),
  status: z.literal('committed'),
});
export type CommitImportResponse = z.infer<typeof commitImportResponseSchema>;

/** 担当者名を移行元として残すメモの行の接頭辞（REQ-050。確定のときに、予定→実の順でメモの末尾に追記する）。 */
export const ORIGIN_ASSIGNEE_MEMO_PREFIX = {
  planned: '移行元の予定担当者：',
  actual: '移行元の実担当者：',
} as const;
