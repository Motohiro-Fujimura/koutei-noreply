/**
 * 移行（REQ-048・NFR-021）の突き合わせの「比べ方」（API 5.2.4(5) の「比べ方の規則」。暫定。発注者の確認待ち）。
 * 元の Excel の CSV の B〜M 列と、取り込み後に #58 で出力した CSV の B〜M 列を比べる。
 *
 * **比べ方が変わる可能性があるため、規則はこのファイルの 1 か所にまとめる**（試験の本体は結果を見るだけ）。
 *  - 日付（予定納期）・日時（開始日時・終了日時）：取り込みと同じ規則（5.3）で両方を直し、値として比べる
 *    （`2026/9/30` と `2026-09-30`、シリアル値と同じ日、`9:00` と `09:00` は一致）。
 *  - 工数（予定工数・実工数）・予実差異：10 進数の値として比べる（`8` と `8.00`、`-0.5` と `-0.50` は一致。浮動小数点にしない）。
 *  - 文字列の列：出力側に `U` をかけ、両方に前後の空白除去（全角空白を含む）をして、完全一致で比べる。
 *  - 空どうしは一致。
 *  - 取り込みで値が決まる列（進捗ステータスが空 → 検査の時点の先頭の状態、担当者）は、呼び出し側が期待値を渡す。
 */
import { unescapeCsvText } from '@app/shared';
import { parseDateCell, parseDateTimeCell } from '../csv/cells.js';

/** B〜M 列の見出し（A 列の No. は比べない）。 */
export const MIGRATION_COLUMNS = [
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
] as const;
export type MigrationColumn = (typeof MIGRATION_COLUMNS)[number];
export type MigrationRow = Readonly<Record<MigrationColumn, string>>;

/** 取り込みで値が決まる列の期待値（元の値からは決まらない列）。 */
export interface MigrationExpectation {
  /** 進捗ステータスが空の行の期待値（検査の時点の先頭の状態名）。 */
  defaultStatus: string;
  /** 担当者の元の名前（空でない）→ 出力されるはずの表示名。未設定にした名前は空文字。 */
  assignee: (sourceName: string) => string;
}

/** 前後の空白を除いた文字列（取り込みと同じ。全角空白を含む）。 */
const trimmed = (s: string): string => s.trim();

/** 10 進の文字列を、100 倍した整数にする（小数第 2 位まで。浮動小数点を使わない）。空は null、数でなければ undefined。 */
function hundredths(raw: string): bigint | null | undefined {
  const s = raw.normalize('NFKC').trim().replace('−', '-');
  if (s === '') return null;
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (m === null) return undefined;
  const frac = (m[3] ?? '').padEnd(2, '0');
  // 小数第 3 位以下が 0 だけなら受ける（`1.500`）。
  if (/[^0]/.test(frac.slice(2))) return undefined;
  const value = BigInt(`${m[2] ?? '0'}${frac.slice(0, 2)}`);
  return m[1] === '-' ? -value : value;
}

type Normalized = { kind: 'ok'; value: string | null } | { kind: 'unreadable'; raw: string };

const ok = (value: string | null): Normalized => ({ kind: 'ok', value });

function viaParser(raw: string, parse: (s: string) => { ok: boolean; value?: string }): Normalized {
  const s = raw.trim();
  if (s === '') return ok(null);
  const r = parse(s);
  return r.ok && r.value !== undefined ? ok(r.value) : { kind: 'unreadable', raw };
}

function decimal(raw: string): Normalized {
  const h = hundredths(raw);
  if (h === undefined) return { kind: 'unreadable', raw };
  return ok(h === null ? null : h.toString());
}

/** 元の B〜M 列と出力の B〜M 列を比べ、違いを「列：元の値 → 出力の値」で返す（一致なら空）。 */
export function compareMigrationRow(
  source: MigrationRow,
  exported: MigrationRow,
  expected: MigrationExpectation,
): string[] {
  const diffs: string[] = [];
  const report = (col: MigrationColumn, a: string, b: string): void => {
    diffs.push(`${col}：${JSON.stringify(a)} → ${JSON.stringify(b)}`);
  };
  const value = (col: MigrationColumn, normalize: (raw: string) => Normalized): void => {
    const a = normalize(source[col]);
    const b = normalize(exported[col]);
    if (a.kind === 'unreadable' || b.kind === 'unreadable') {
      report(col, source[col], exported[col]);
      return;
    }
    if (a.value !== b.value) report(col, source[col], exported[col]);
  };
  /** 文字列の列：出力側に U をかけ、両方を前後の空白除去して完全一致。`want` を渡すと、元の値ではなくその期待値と比べる。 */
  const text = (col: MigrationColumn, want?: string): void => {
    const a = want ?? trimmed(source[col]);
    const b = trimmed(unescapeCsvText(trimmed(exported[col])));
    if (a !== b) report(col, source[col], exported[col]);
  };

  text('案件区分');
  text('案件名');
  text('タスク');
  text(
    '進捗ステータス',
    trimmed(source['進捗ステータス']) === '' ? expected.defaultStatus : undefined,
  );
  value('予定納期', (raw) => viaParser(raw, parseDateCell));
  value('予定工数(h)', decimal);
  for (const col of ['予定担当者', '実担当者'] as const) {
    const name = trimmed(source[col]);
    text(col, name === '' ? '' : expected.assignee(name));
  }
  value('開始日時', (raw) => viaParser(raw, parseDateTimeCell));
  value('終了日時', (raw) => viaParser(raw, parseDateTimeCell));
  value('実工数(h)', decimal);
  value('予実差異工数(h)', decimal);
  return diffs;
}
