/** 検査エラー（400 CSV_VALIDATION_FAILED の `errors[]`。API 4.10 #59・5.4）の整理。 */
import type { FieldError } from '../../shared';

export type RowError = FieldError;

export interface SplitErrors {
  /** 行に結びつかない（`row` が null）ファイル全体の誤り */
  file: RowError[];
  /** 行ごとのエラー（受け取った順） */
  rows: RowError[];
  /** 行エラーの総数（サーバーが切り詰めたときは受け取った件数より多い。RV5-001） */
  total: number;
  /** サーバーが一部だけを返したか */
  truncated: boolean;
}

export function splitErrors(
  errors: readonly RowError[],
  ext: { errorCount?: number | undefined; errorsTruncated?: boolean | undefined } = {},
): SplitErrors {
  const file: RowError[] = [];
  const rows: RowError[] = [];
  for (const e of errors) {
    if (e.row === null || e.row === undefined) file.push(e);
    else rows.push(e);
  }
  // 総数は受け取った行エラーの件数より少なくならない（不整合な値は無視する）
  const total =
    typeof ext.errorCount === 'number' && ext.errorCount >= rows.length
      ? ext.errorCount
      : rows.length;
  return { file, rows, total, truncated: ext.errorsTruncated === true && total > rows.length };
}

/**
 * サーバーの `message` は「3行目（No.1）：予定納期の形式が不正です」の形。表では行・No. を別の列に出すので、
 * 先頭の「N行目（No.x）：」を取り除いて理由だけにする（形が違えばそのまま）。
 */
export function reasonOf(e: Pick<RowError, 'message'>): string {
  return e.message.replace(/^\d+行目(（No\.[^）]*）)?：/, '');
}

export type ErrorSort = 'row' | 'field';

/** 絞り込み（項目名）と並べ替え。同順位は受け取った順（安定） */
export function arrangeErrors(
  rows: readonly RowError[],
  filterField: string | null,
  sort: ErrorSort,
): RowError[] {
  const filtered =
    filterField === null ? [...rows] : rows.filter((r) => (r.field ?? '') === filterField);
  const rowOf = (e: RowError) => e.row ?? 0;
  return filtered
    .map((e, i) => ({ e, i }))
    .sort((a, b) =>
      sort === 'field'
        ? (a.e.field ?? '').localeCompare(b.e.field ?? '', 'ja') ||
          rowOf(a.e) - rowOf(b.e) ||
          a.i - b.i
        : rowOf(a.e) - rowOf(b.e) || a.i - b.i,
    )
    .map((x) => x.e);
}

/** 項目名の一覧（絞り込みの選択肢）。出現順 */
export function fieldNames(rows: readonly RowError[]): string[] {
  return [...new Set(rows.map((r) => r.field ?? '').filter((f) => f !== ''))];
}

/** 長い値の省略（40文字。全文は名札に出す。設計 7.13.3） */
export function shortenValue(value: string, max = 40): string {
  const chars = [...value];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : value;
}
