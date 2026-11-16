/**
 * タスクの表示規則（設計 5.6）。期限の判定は `@app/shared` の `dueState`、予実差異は `hoursVariance`（実装メモ W3-2）。
 * 判定は応答の today・dueSoonDays を使い、端末の時計は使わない。
 */
import { dueState, hoursVariance } from '../../shared';

export type DueKind = 'overdue' | 'soon';
export interface DueInfo {
  kind: DueKind;
  /** overdue：超過日数、soon：あと何日（0＝本日） */
  days: number;
}

function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1) / 86_400_000);
}

/** 完了扱い・予定終了日が空のタスクは null（どの強調も出さない。REQ-040） */
export function dueInfo(
  plannedEndDate: string | null,
  today: string,
  dueSoonDays: number,
  isDone: boolean,
): DueInfo | null {
  const kind = dueState({ plannedEndDate, isDone, today, dueSoonDays });
  if (kind === null || plannedEndDate === null) return null;
  const diff = dayNumber(plannedEndDate) - dayNumber(today);
  return kind === 'overdue' ? { kind, days: -diff } : { kind, days: diff };
}

/** 全角の数字・記号を半角にする（設計 5.12）。前後の空白は除く */
export function toHalfWidth(text: string): string {
  return text
    .replace(/[０-９．－＋]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[。]/g, '.')
    .trim();
}

const HOURS_PATTERN = /^\d{1,3}(\.\d{1,2})?$/;

/** 予実差異（実−予定）。どちらかが空・不正なら null。例 "-4.50"（符号は負のときだけ） */
export function varianceOf(planned: string | null, actual: string | null): string | null {
  if (planned === null || actual === null) return null;
  const p = toHalfWidth(planned);
  const a = toHalfWidth(actual);
  if (!HOURS_PATTERN.test(p) || !HOURS_PATTERN.test(a)) return null;
  return hoursVariance(p, a);
}

export type VarianceTone = 'over' | 'short' | 'zero' | 'none';

export function describeVariance(value: string | null): { text: string; tone: VarianceTone } {
  if (value === null || value === '') return { text: '—', tone: 'none' };
  const n = Number(value);
  if (n > 0) return { text: `+${value.replace(/^\+/, '')}h ▲`, tone: 'over' };
  if (n < 0) return { text: `${value}h ▼`, tone: 'short' };
  return { text: '0.00h', tone: 'zero' };
}

export function formatHours(value: string | null): string {
  return value === null || value === '' ? '—' : `${value}h`;
}

/** `2026-12-05` → `2026/12/05` */
export function formatDate(value: string | null): string {
  return value ? value.replace(/-/g, '/') : '—';
}

/** カード用：`12/5`。年が違えば `2027/12/5` */
export function formatShortDate(value: string | null, today: string): string {
  if (!value) return '—';
  const [y, m, d] = value.split('-');
  const md = `${Number(m)}/${Number(d)}`;
  return y === today.slice(0, 4) ? md : `${y}/${md}`;
}
