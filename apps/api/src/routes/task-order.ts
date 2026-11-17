/**
 * かんばんの順序キー（分数的な順序キー。データ編 2.9。DES-065）の純粋な部分。DB には触れない。
 * キーは `0-9A-Za-z` の文字列で、`COLLATE "C"`（コードポイント順）で比べる。同じキーは許し、並びは `(sort_key, id)`。
 * 2枚のカードの間に入れるときは前後のキーの間の文字列を1つ作り、動かしたカードだけを更新する。
 * 作れないとき（前後が同じ・逆転している、64文字を超える）は null を返し、呼び出し側が列全体を振り直す。
 */
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/** `tasks.sort_key` の最大の長さ（varchar(64)）。 */
export const SORT_KEY_MAX_LENGTH = 64;

const KEY_PATTERN = /^[0-9A-Za-z]+$/;

/**
 * lower と upper の間のキー。null は端（lower＝列の先頭、upper＝列の末尾）。
 * 前後が同じ・逆転している、ライブラリが拒否する（形式が不正）、長さが上限を超えるときは null。
 */
export function keyBetween(lower: string | null, upper: string | null): string | null {
  // ライブラリは逆順の指定を入れ替えて受けるが、ここでは「前が後より小さい」ことを呼び出しの前提にする。
  if (lower !== null && upper !== null && lower >= upper) return null;
  try {
    const key = generateKeyBetween(lower, upper);
    return key.length <= SORT_KEY_MAX_LENGTH && KEY_PATTERN.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** n 枚分の、均等な間隔のキー（振り直し用）。昇順。 */
export function evenKeys(n: number): string[] {
  return generateNKeysBetween(null, null, n);
}

/** 並びの比較（`(sort_key, id)`。キーは C 照合順序＝コードポイント順、同じキーは ID 順）。 */
export function compareByKey(
  a: { key: string; id: string },
  b: { key: string; id: string },
): number {
  if (a.key !== b.key) return a.key < b.key ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 列の全カード（動かすカードを除く。並び順）に動かすカードを挿入した結果のキーを、均等に振り直す。
 * `index` は挿入位置（0＝先頭、others.length＝末尾）。戻り値は、他のカードの新しいキーと、動かすカードのキー。
 */
export function rebalanceWithInsert(
  others: readonly { id: string }[],
  index: number,
): { others: { id: string; key: string }[]; self: string } {
  const keys = evenKeys(others.length + 1);
  const at = Math.max(0, Math.min(index, others.length));
  const assigned: { id: string; key: string }[] = [];
  let self = '';
  let k = 0;
  for (let i = 0; i <= others.length; i++) {
    const key = keys[k++] ?? '';
    if (i === at) self = key;
    else {
      const other = others[i < at ? i : i - 1];
      if (other !== undefined) assigned.push({ id: other.id, key });
    }
  }
  return { others: assigned, self };
}

/**
 * `lower` の後ろに n 個のキー（昇順）。`lower` が null なら列の先頭から。
 * `lower` の形式が不正、またはキーが長さの上限（64 文字）を超えるときは null（呼び出し側が列全体を振り直す。RV5-012）。
 */
export function keysAfter(lower: string | null, n: number): string[] | null {
  if (n <= 0) return [];
  try {
    const keys = generateNKeysBetween(lower, null, n);
    return keys.every((k) => k.length <= SORT_KEY_MAX_LENGTH && KEY_PATTERN.test(k)) ? keys : null;
  } catch {
    return null;
  }
}
