/**
 * 取り込む CSV の全行の検査と正規化（API 5.3。DES-063・066）。純粋な関数で、DB には触れない
 * （参照データは呼び出し側が `ValidationRefs` として渡す）。
 *
 *  - 1 件でも誤りがあれば何も登録しない（全件か 0 件。REQ-049）ので、誤りは全件集めて返す。
 *  - 文字列の列：前後の空白除去 → 逆変換 U → 禁止文字の検査（共有の `hasForbiddenChars`。画面・API と同じ集合。SEC-069・078・085）。
 *    1 行の列はセルの中の改行も拒否し、改行を許すのはメモだけ（値を変えて取り込まない）。
 *  - 外部由来の値（`=…` で始まるなど）は拒否・書き換えをせずそのまま保存する（NFR-021。出力のときだけ E で無害化する）。
 */
import {
  CSV_COLUMNS,
  CSV_LIMITS,
  MAX_LENGTH,
  codePointLength,
  csvColumnForHeader,
  hasForbiddenChars,
  isFormulaLike,
  isOrdered,
  unescapeCsvText,
  type CsvColumnKey,
  type CsvImportColumnKey,
  type CsvRowError,
  type CsvRowErrorCode,
  type ImportWarning,
} from '@app/shared';
import { decodeCsvBytes } from './decode.js';
import { makeRowError, type ReasonParams } from './errors.js';
import { parseCsvRecords } from './parse.js';
import {
  parseDateCell,
  parseDateTimeCell,
  parseHoursCell,
  parseProgressCell,
  type CellResult,
} from './cells.js';

/** 確定時にそのまま登録に使う、1 行の正規化済みの値（csv_import_rows.data）。 */
export interface ImportRowData {
  category: string;
  project: string;
  process: string | null;
  name: string;
  /** 状態名（空は先頭の状態の名前に解決済み）。確定のときに名前で引き直す。 */
  status: string;
  plannedStartDate: string | null;
  plannedEndDate: string | null;
  plannedHours: string | null;
  actualHours: string | null;
  plannedAssignee: string | null;
  actualAssignee: string | null;
  /** ISO 8601（日本時間のオフセット付き）。 */
  actualStartAt: string | null;
  actualEndAt: string | null;
  progress: number;
  memo: string | null;
}

export interface ValidatedRow {
  rowNo: number;
  sourceNo: string | null;
  data: ImportRowData;
}

/** 検査のために DB から読んでおく参照データ。 */
export interface ValidationRefs {
  /** 有効な状態（設定順。先頭が既定）。 */
  statusNames: readonly string[];
  /** 有効な区分の名前。 */
  categoryNames: ReadonlySet<string>;
  /** プロジェクト（アーカイブ中も含む）を名前で。 */
  projects: ReadonlyMap<
    string,
    { id: string; categoryName: string; isArchived: boolean; processNames: ReadonlySet<string> }
  >;
  /** 一致とみなす利用者（有効で匿名化されていない）を、NFKC・前後の空白除去後の表示名で。 */
  users: ReadonlyMap<string, { id: string; displayName: string }>;
}

/** 担当者名ごとの集計（確認画面の一致しない担当者・追加するメンバーの元になる）。 */
export interface StoredSummary {
  newProjects: { name: string; categoryName: string; taskCount: number }[];
  newCategories: string[];
  newProcesses: { projectName: string; name: string }[];
  existingProjects: { id: string; name: string; taskCount: number }[];
  /**
   * 登録ユーザーと自動で一致しなかった名前（件数と、その名前が出るプロジェクトの名前）。
   * 名前は NFKC・前後の空白除去（`normalizeAssigneeName`）をかけた形でまとめる（全角・半角の違いで別の行にしない。RV5-016）。
   * 対応づけ（mapping）の鍵もこの形。
   */
  unmatchedAssignees: {
    sourceName: string;
    plannedRowCount: number;
    actualRowCount: number;
    projectNames: string[];
  }[];
  /**
   * 自動で一致した利用者（その利用者が担当者になるプロジェクトの名前）。`normalizedName` は一致した名前（正規化後）。
   * 確定は、名前で引き直さずにこの利用者 ID を使う（検査の後の表示名の入れ替えで、別の人にならないように。RV5-005）。
   */
  matchedAssignees: {
    userId: string;
    normalizedName: string;
    displayName: string;
    projectNames: string[];
  }[];
}

export type ValidationResult =
  | {
      ok: false;
      /** 行番号の順の先頭 `CSV_LIMITS.maxReportedErrors` 件。 */
      errors: CsvRowError[];
      /** 誤りの総数。 */
      totalErrors: number;
      /** コードごとの誤りの数（全件で数える。切り詰めの影響を受けない。監査ログ用。RV5-008）。 */
      codeCounts: Record<string, number>;
    }
  | {
      ok: true;
      encoding: 'UTF-8' | 'Shift_JIS';
      rows: ValidatedRow[];
      excludedExampleRows: number;
      /**
       * 見出し行の知らない列（重複を除く。最大 `maxUnknownColumns` 件・1 件 `maxUnknownColumnLength` 文字まで。
       * 使えない文字は U+FFFD に置き換えた表示用の名前）。
       */
      unknownColumns: string[];
      /** 読み飛ばした知らない見出しの総数（重複を除く。`unknownColumns` に載せきれなかった分も含む）。 */
      unknownColumnCount: number;
      warnings: ImportWarning[];
      summary: StoredSummary;
    };

/** 1 行の列ごとの上限（API 5.3）。 */
const TEXT_LIMITS = {
  category: MAX_LENGTH.categoryName,
  project: MAX_LENGTH.projectName,
  task: MAX_LENGTH.taskName,
  process: MAX_LENGTH.processName,
  plannedAssignee: 100,
  actualAssignee: 100,
  memo: MAX_LENGTH.memo,
  status: MAX_LENGTH.statusName,
} as const;

const headerOf = (key: CsvColumnKey): string =>
  CSV_COLUMNS.find((c) => c.key === key)?.header ?? key;

/** 検査の途中の 1 行の集計（セルの文字列の整形）。 */
interface TextCell {
  value: string;
  /** U が先頭の `'` を外した。 */
  apostropheRemoved: boolean;
  formulaLike: boolean;
}

function prepareText(raw: string): TextCell {
  const trimmed = raw.trim();
  const value = unescapeCsvText(trimmed);
  return { value, apostropheRemoved: value !== trimmed, formulaLike: isFormulaLike(value) };
}

/**
 * 誤りを全件、軽い形のまま集め、最後に行番号の順の先頭 `maxReportedErrors` 件だけを文にする。
 * セルの誤りを全行分足したあとにプロジェクトの誤りを足すので、足した順に切ると行の順にならない（RV5-008）。
 */
class ErrorCollector {
  private readonly all: Parameters<typeof makeRowError>[0][] = [];
  add(e: Parameters<typeof makeRowError>[0]): void {
    this.all.push(e);
  }
  get total(): number {
    return this.all.length;
  }
  /** 行番号の順（ファイル全体の問題は先頭。同じ行は足した順）。 */
  result(): Extract<ValidationResult, { ok: false }> {
    const sorted = [...this.all].sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
    const codeCounts: Record<string, number> = {};
    for (const e of sorted) codeCounts[e.code] = (codeCounts[e.code] ?? 0) + 1;
    return {
      ok: false,
      errors: sorted.slice(0, CSV_LIMITS.maxReportedErrors).map(makeRowError),
      totalErrors: sorted.length,
      codeCounts,
    };
  }
}

/** ファイル全体の問題（行のないエラー 1 件）で終わる結果。 */
export function csvFileError(
  code: CsvRowErrorCode,
  record: number | null = null,
  params?: ReasonParams,
): ValidationResult {
  const c = new ErrorCollector();
  c.add({
    row: record,
    no: null,
    field: null,
    value: null,
    code,
    ...(params === undefined ? {} : { params }),
  });
  return c.result();
}

/** データ行をこの件数ごとに時間を判定する（SEC-097 ④）。 */
const DEADLINE_CHECK_EVERY = 100;

/** 使えない文字を置き換えて示す（保存・表示用。取り込む値ではない。SEC-100）。 */
const REPLACEMENT_CHAR = String.fromCodePoint(0xfffd);

/**
 * 見出しの知らない列の名前を、保存・表示する形にする：長さを切り（コードポイント）、使えない文字
 * （1 行の項目の集合・改行）を U+FFFD に置き換える。
 */
function displayHeaderName(text: string): string {
  const max = CSV_LIMITS.maxUnknownColumnLength;
  // 5MB の 1 セルを全部コードポイントに分けない（先頭 max 文字は、多くても max*2 UTF-16 単位の中にある）。
  return Array.from(text.length > max * 2 ? text.slice(0, max * 2) : text)
    .slice(0, max)
    .map((c) => (c === '\n' || hasForbiddenChars(c, false) ? REPLACEMENT_CHAR : c))
    .join('');
}

export function validateCsv(
  bytes: Uint8Array,
  refs: ValidationRefs,
  options: { now?: () => number; timeLimitMs?: number } = {},
): ValidationResult {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeLimitMs ?? CSV_LIMITS.parseTimeLimitMs);

  const decoded = decodeCsvBytes(bytes);
  if (!decoded.ok) return csvFileError(decoded.code);

  // 見出し探しの範囲＋データ行の上限＋1 件まで読めば、行数の超過を判定できる。
  const parsed = parseCsvRecords(
    decoded.text,
    CSV_LIMITS.maxHeaderSearchRecords + CSV_LIMITS.maxDataRows + 1,
    CSV_LIMITS.maxColumns,
  );
  if (!parsed.ok) {
    return parsed.reason === 'too-many-columns'
      ? csvFileError('CSV_TOO_MANY_COLUMNS', parsed.record, { max: CSV_LIMITS.maxColumns })
      : csvFileError('CSV_MALFORMED', parsed.record);
  }
  const records = parsed.records;
  if (now() > deadline) return csvFileError('CSV_TIMEOUT');

  // ---- 見出し行：「案件名」と「タスク」の両方を含む最初のレコード ----
  let headerIndex = -1;
  for (let i = 0; i < Math.min(records.length, CSV_LIMITS.maxHeaderSearchRecords); i += 1) {
    const keys = new Set((records[i] ?? []).map((c) => csvColumnForHeader(c)?.key));
    if (keys.has('project') && keys.has('task')) {
      headerIndex = i;
      break;
    }
    if (now() > deadline) return csvFileError('CSV_TIMEOUT');
  }
  if (headerIndex < 0) return csvFileError('CSV_HEADER_NOT_FOUND');
  const headerRecord = records[headerIndex] ?? [];

  // ---- 列の判別（見出し名。順序不問。知らない見出しは読み飛ばす） ----
  const columnIndex = new Map<CsvColumnKey, number>();
  const unknownColumns: string[] = [];
  /** 重複の判定は Set で（列の数に上限があっても、件数の 2 乗の処理にしない。SEC-097 ②）。 */
  const unknownSeen = new Set<string>();
  const duplicated: string[] = [];
  headerRecord.forEach((cell, i) => {
    const col = csvColumnForHeader(cell);
    if (col === undefined) {
      const text = cell.trim();
      if (text === '') return;
      const name = displayHeaderName(text);
      if (unknownSeen.has(name)) return;
      unknownSeen.add(name);
      // 上限を超えた分は載せず、総数だけ数える（SEC-100）。
      if (unknownColumns.length < CSV_LIMITS.maxUnknownColumns) unknownColumns.push(name);
      return;
    }
    if (columnIndex.has(col.key)) {
      if (!duplicated.includes(col.header)) duplicated.push(col.header);
      return;
    }
    columnIndex.set(col.key, i);
  });
  const headerErrors = new ErrorCollector();
  for (const h of duplicated) {
    headerErrors.add({
      row: null,
      no: null,
      field: h,
      value: null,
      code: 'CSV_DUPLICATE_COLUMN',
    });
  }
  if (!columnIndex.has('category')) {
    headerErrors.add({
      row: null,
      no: null,
      field: headerOf('category'),
      value: null,
      code: 'CSV_REQUIRED_COLUMN_MISSING',
    });
  }
  if (headerErrors.total > 0) return headerErrors.result();

  const dataRecords = records.slice(headerIndex + 1);
  if (dataRecords.length > CSV_LIMITS.maxDataRows) return csvFileError('CSV_TOO_MANY_ROWS');

  // ---- データ行 ----
  const errors = new ErrorCollector();
  const rows: ValidatedRow[] = [];
  let excludedExampleRows = 0;
  let apostropheRemovedCount = 0;
  let formulaLikeCount = 0;
  const defaultStatus = refs.statusNames[0] ?? '';
  /** プロジェクトと区分の組の検査のため、行ごとに読めた値を控える（ほかの項目に誤りがあっても検査する）。 */
  const partial: PartialRow[] = [];

  let timedOut = false;
  dataRecords.forEach((record, i) => {
    if (timedOut) return;
    if (i % DEADLINE_CHECK_EVERY === 0 && now() > deadline) {
      timedOut = true;
      return;
    }
    const rowNo = headerIndex + 2 + i; // レコード番号（先頭が 1）。見出しの次の行から。
    const cell = (key: CsvColumnKey): string => {
      const idx = columnIndex.get(key);
      return idx === undefined ? '' : (record[idx] ?? '');
    };
    const noRaw = cell('no').trim();
    const no = noRaw === '' ? null : noRaw;

    // 見出しより右の列に値があれば誤り（空のセルだけの余分な列は、Excel の保存で付くので許す）。
    const extraNonEmpty = record.slice(headerRecord.length).some((c) => c.trim() !== '');
    if (extraNonEmpty) {
      errors.add({ row: rowNo, no, field: null, value: null, code: 'CSV_ROW_COLUMN_COUNT' });
      return;
    }

    // 空行（取り込む列がすべて空。No. だけ・計算列だけが入った行も空とみなす）は読み飛ばす（行数に数えない）。
    if (IMPORTABLE_COLUMNS.every((c) => cell(c.key).trim() === '')) return;

    // 記入例の行（No. が 0 で、案件名が「（記入例）」で始まる）は除外して数える。
    if (
      noRaw.normalize('NFKC') === '0' &&
      cell('project').normalize('NFKC').trim().startsWith('(記入例)')
    ) {
      excludedExampleRows += 1;
      return;
    }

    const rowErrors: Parameters<typeof makeRowError>[0][] = [];
    const push = (
      key: CsvColumnKey,
      raw: string,
      code: CsvRowErrorCode,
      params?: ReasonParams,
    ): void => {
      rowErrors.push({
        row: rowNo,
        no,
        field: headerOf(key),
        value: raw,
        code,
        ...(params === undefined ? {} : { params }),
      });
    };

    /** 文字列の列。空は ''。検査に通れば整形後の値を返す。 */
    const text = (
      key: 'category' | 'project' | 'task' | 'process' | 'plannedAssignee' | 'actualAssignee',
      required: boolean,
    ): string | null => {
      const raw = cell(key);
      const t = prepareText(raw);
      if (t.value === '') {
        if (required) push(key, raw, 'REQUIRED');
        return required ? null : '';
      }
      if (hasForbiddenChars(t.value, false) || t.value.includes('\n')) {
        push(key, raw, 'TEXT_INVALID_CHAR');
        return null;
      }
      if (codePointLength(t.value) > TEXT_LIMITS[key]) {
        push(key, raw, 'TOO_LONG', { max: TEXT_LIMITS[key] });
        return null;
      }
      if (t.apostropheRemoved) apostropheRemovedCount += 1;
      if (t.formulaLike) formulaLikeCount += 1;
      return t.value;
    };

    const category = text('category', true);
    const project = text('project', true);
    const name = text('task', true);

    // 進捗ステータス：空＝先頭の状態。設定済みの有効な状態名と完全一致。
    let status: string | null = defaultStatus;
    {
      const raw = cell('status');
      const t = prepareText(raw);
      if (t.value !== '') {
        if (hasForbiddenChars(t.value, false) || t.value.includes('\n')) {
          push('status', raw, 'TEXT_INVALID_CHAR');
          status = null;
        } else if (!refs.statusNames.includes(t.value)) {
          push('status', raw, 'STATUS_UNKNOWN', { statusNames: refs.statusNames });
          status = null;
        } else {
          status = t.value;
          if (t.apostropheRemoved) apostropheRemovedCount += 1;
          if (t.formulaLike) formulaLikeCount += 1;
        }
      }
    }

    const optional = <T>(
      key: CsvColumnKey,
      parse: (s: string) => CellResult<T>,
    ): { ok: boolean; value: T | null } => {
      const raw = cell(key).trim();
      if (raw === '') return { ok: true, value: null };
      const r = parse(raw);
      if (r.ok) return { ok: true, value: r.value };
      push(key, raw, r.code);
      return { ok: false, value: null };
    };

    const plannedEnd = optional('plannedEndDate', parseDateCell);
    const plannedStart = optional('plannedStartDate', parseDateCell);
    const plannedHours = optional('plannedHours', parseHoursCell);
    const actualHours = optional('actualHours', parseHoursCell);
    const actualStart = optional('actualStartAt', parseDateTimeCell);
    const actualEnd = optional('actualEndAt', parseDateTimeCell);
    const plannedAssignee = text('plannedAssignee', false);
    const actualAssignee = text('actualAssignee', false);
    const process = text('process', false);
    const progressRaw = cell('progress').trim();
    let progress: number | null = 0;
    if (progressRaw !== '') {
      const r = parseProgressCell(progressRaw);
      if (r.ok) progress = r.value;
      else {
        push('progress', progressRaw, r.code);
        progress = null;
      }
    }

    // メモ：複数行の集合を使う。担当者名の追記前に 2,000 文字以内。
    let memo: string | null = null;
    let memoOk = true;
    {
      const raw = cell('memo');
      const t = prepareText(raw);
      if (t.value !== '') {
        if (hasForbiddenChars(t.value, true)) {
          push('memo', raw, 'TEXT_INVALID_CHAR');
          memoOk = false;
        } else if (codePointLength(t.value) > TEXT_LIMITS.memo) {
          push('memo', raw, 'TOO_LONG', { max: TEXT_LIMITS.memo });
          memoOk = false;
        } else {
          memo = t.value;
          if (t.apostropheRemoved) apostropheRemovedCount += 1;
          if (t.formulaLike) formulaLikeCount += 1;
        }
      }
    }

    // 日程・実績日時の前後（両方が正しく読めたときだけ）。
    if (plannedStart.ok && plannedEnd.ok && !isOrdered(plannedStart.value, plannedEnd.value)) {
      push('plannedEndDate', cell('plannedEndDate'), 'DATE_ORDER');
    }
    if (actualStart.ok && actualEnd.ok && !isOrdered(actualStart.value, actualEnd.value)) {
      push('actualEndAt', cell('actualEndAt'), 'DATETIME_ORDER');
    }

    for (const e of rowErrors) errors.add(e);
    if (
      rowErrors.length > 0 ||
      category === null ||
      project === null ||
      name === null ||
      status === null ||
      progress === null ||
      !memoOk
    ) {
      // 後の項目間の検査（プロジェクトと区分の組み）のため、読めた値だけ控えておく。
      if (category !== null && project !== null) {
        partial.push({ rowNo, no, category, project });
      }
      return;
    }
    partial.push({ rowNo, no, category, project });
    rows.push({
      rowNo,
      sourceNo: no,
      data: {
        category,
        project,
        process: process === null || process === '' ? null : process,
        name,
        status,
        plannedStartDate: plannedStart.value,
        plannedEndDate: plannedEnd.value,
        plannedHours: plannedHours.value,
        actualHours: actualHours.value,
        plannedAssignee:
          plannedAssignee === null || plannedAssignee === '' ? null : plannedAssignee,
        actualAssignee: actualAssignee === null || actualAssignee === '' ? null : actualAssignee,
        actualStartAt: actualStart.value,
        actualEndAt: actualEnd.value,
        progress,
        memo,
      },
    });
  });

  if (timedOut || now() > deadline) return csvFileError('CSV_TIMEOUT');

  // ---- プロジェクトと区分の組み（ファイル内・既存のプロジェクトとの食い違い、アーカイブ中への取り込み） ----
  const firstOf = new Map<string, { rowNo: number; category: string }>();
  for (const p of partial) {
    const existing = refs.projects.get(p.project);
    if (existing !== undefined) {
      if (existing.isArchived) {
        errors.add({
          row: p.rowNo,
          no: p.no,
          field: headerOf('project'),
          value: p.project,
          code: 'PROJECT_ARCHIVED_TARGET',
        });
      } else if (existing.categoryName !== p.category) {
        errors.add({
          row: p.rowNo,
          no: p.no,
          field: headerOf('category'),
          value: p.category,
          code: 'PROJECT_CATEGORY_CONFLICT',
          params: {
            conflict: `${p.rowNo}行目は「${p.category}」／既存のプロジェクトの区分は「${existing.categoryName}」`,
          },
        });
      }
      continue;
    }
    const first = firstOf.get(p.project);
    if (first === undefined) {
      firstOf.set(p.project, { rowNo: p.rowNo, category: p.category });
    } else if (first.category !== p.category) {
      errors.add({
        row: p.rowNo,
        no: p.no,
        field: headerOf('category'),
        value: p.category,
        code: 'PROJECT_CATEGORY_CONFLICT',
        params: {
          conflict: `${first.rowNo}行目は「${first.category}」／${p.rowNo}行目は「${p.category}」`,
        },
      });
    }
  }

  // 行番号の順に並べて先頭の 5,000 件だけを文にする（セルの検査とプロジェクトの検査が混ざるため）。
  if (errors.total > 0) return errors.result();

  const warnings: ImportWarning[] = [];
  if (apostropheRemovedCount > 0) {
    warnings.push({
      code: 'LEADING_APOSTROPHE_REMOVED',
      message: `先頭の ' を外して取り込む値が${apostropheRemovedCount}件あります（出力した CSV で、記号の前に付く印と同じ形のため）`,
      count: apostropheRemovedCount,
    });
  }
  if (formulaLikeCount > 0) {
    warnings.push({
      code: 'FORMULA_LIKE_VALUES',
      message: `式として解釈されうる記号（= + - @ など）で始まる値が${formulaLikeCount}件あります。値はそのまま保存し、CSV を出力するときは先頭に ' を付けます`,
      count: formulaLikeCount,
    });
  }

  return {
    ok: true,
    encoding: decoded.encoding,
    rows,
    excludedExampleRows,
    unknownColumns,
    unknownColumnCount: unknownSeen.size,
    warnings,
    summary: summarize(rows, refs),
  };
}

interface PartialRow {
  rowNo: number;
  no: string | null;
  category: string;
  project: string;
}

const IMPORT_KEYS: ReadonlySet<string> = new Set<CsvImportColumnKey>([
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
]);

/** 取り込む列（見出しの指定がある列）。行ごとに作り直さない。 */
const IMPORTABLE_COLUMNS = CSV_COLUMNS.filter((c) => IMPORT_KEYS.has(c.key));

/** 担当者名の照合用の正規化（NFKC・前後の空白除去。API 4.10 #59）。 */
export function normalizeAssigneeName(name: string): string {
  return name.normalize('NFKC').trim();
}

/** 確認画面の元になる集計（新規・既存のプロジェクト、新しい区分・工程、担当者の対応）。 */
function summarize(rows: readonly ValidatedRow[], refs: ValidationRefs): StoredSummary {
  const newProjects = new Map<string, { name: string; categoryName: string; taskCount: number }>();
  const existingProjects = new Map<string, { id: string; name: string; taskCount: number }>();
  const newCategories: string[] = [];
  const newProcesses: { projectName: string; name: string }[] = [];
  const seenProcess = new Set<string>();
  const unmatched = new Map<
    string,
    { plannedRowCount: number; actualRowCount: number; projectNames: Set<string> }
  >();
  const matched = new Map<
    string,
    { normalizedName: string; displayName: string; projectNames: Set<string> }
  >();

  const noteAssignee = (name: string | null, kind: 'planned' | 'actual', project: string): void => {
    if (name === null) return;
    const key = normalizeAssigneeName(name);
    const user = refs.users.get(key);
    if (user !== undefined) {
      const m = matched.get(user.id) ?? {
        normalizedName: key,
        displayName: user.displayName,
        projectNames: new Set(),
      };
      m.projectNames.add(project);
      matched.set(user.id, m);
      return;
    }
    const u = unmatched.get(key) ?? {
      plannedRowCount: 0,
      actualRowCount: 0,
      projectNames: new Set<string>(),
    };
    if (kind === 'planned') u.plannedRowCount += 1;
    else u.actualRowCount += 1;
    u.projectNames.add(project);
    unmatched.set(key, u);
  };

  for (const { data: d } of rows) {
    const existing = refs.projects.get(d.project);
    if (existing === undefined) {
      const p = newProjects.get(d.project) ?? {
        name: d.project,
        categoryName: d.category,
        taskCount: 0,
      };
      p.taskCount += 1;
      newProjects.set(d.project, p);
      if (!refs.categoryNames.has(d.category) && !newCategories.includes(d.category)) {
        newCategories.push(d.category);
      }
    } else {
      const p = existingProjects.get(d.project) ?? {
        id: existing.id,
        name: d.project,
        taskCount: 0,
      };
      p.taskCount += 1;
      existingProjects.set(d.project, p);
    }
    if (d.process !== null) {
      const known = existing?.processNames.has(d.process) ?? false;
      const key = `${d.project}\u0000${d.process}`;
      if (!known && !seenProcess.has(key)) {
        seenProcess.add(key);
        newProcesses.push({ projectName: d.project, name: d.process });
      }
    }
    noteAssignee(d.plannedAssignee, 'planned', d.project);
    noteAssignee(d.actualAssignee, 'actual', d.project);
  }

  return {
    newProjects: [...newProjects.values()],
    newCategories,
    newProcesses,
    existingProjects: [...existingProjects.values()],
    unmatchedAssignees: [...unmatched.entries()].map(([sourceName, u]) => ({
      sourceName,
      plannedRowCount: u.plannedRowCount,
      actualRowCount: u.actualRowCount,
      projectNames: [...u.projectNames],
    })),
    matchedAssignees: [...matched.entries()].map(([userId, m]) => ({
      userId,
      normalizedName: m.normalizedName,
      displayName: m.displayName,
      projectNames: [...m.projectNames],
    })),
  };
}
