/**
 * 日付（時刻なし）の変換（DES-036・DES-034）。
 * DB の `date` は UTC 0時の Date で返るため、変換はこの関数だけで行い、
 * 他の場所で Date のローカルタイムゾーンを使わない。
 */
import { DATE_MAX, DATE_MIN } from './constants.js';

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 形式が `yyyy-mm-dd` で、暦に実在する日付か（2月30日などを拒否）。 */
export function isRealDate(value: string): boolean {
  const m = DATE_PATTERN.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

export function isInDateRange(value: string): boolean {
  // 同じ桁数の `yyyy-mm-dd` は文字列の比較が日付の比較と一致する。
  return value >= DATE_MIN && value <= DATE_MAX;
}

/** DB の date（UTC 0時の Date）を `yyyy-mm-dd` にする。 */
export function toDateOnly(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** `yyyy-mm-dd` を DB の date 用の UTC 0時の Date にする。実在しなければ例外。 */
export function fromDateOnly(value: string): Date {
  if (!isRealDate(value)) throw new RangeError('日付の形式が正しくありません');
  return new Date(`${value}T00:00:00.000Z`);
}

/** 日本時間（Asia/Tokyo）での「今日」。端末の時計ではなくサーバーの時刻から求める。 */
export function todayInJst(now: Date): string {
  return toDateOnly(new Date(now.getTime() + JST_OFFSET_MS));
}

/**
 * 日本時間のオフセット付きの ISO 8601（`2026-09-15T09:00:00+09:00`。API 2.1）。秒未満は切り捨てる。
 * 応答の日時は必ずこの形で出す（保存は UTC）。
 */
export function toJstIso(date: Date): string {
  const jst = new Date(date.getTime() + JST_OFFSET_MS);
  return `${jst.toISOString().slice(0, 19)}+09:00`;
}
