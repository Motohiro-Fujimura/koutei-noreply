import { describe, expect, it } from 'vitest';
import {
  compareByKey,
  evenKeys,
  keyBetween,
  keysAfter,
  rebalanceWithInsert,
  SORT_KEY_MAX_LENGTH,
} from './task-order.js';

const PATTERN = /^[0-9A-Za-z]+$/;

describe('keyBetween（データ編 2.9。分数的な順序キー）', () => {
  it('端（null）と、2つのキーの間にキーを作る。結果は両側の間に並ぶ（コードポイント順）', () => {
    const first = keyBetween(null, null);
    expect(first).not.toBeNull();
    const after = keyBetween(first, null);
    const before = keyBetween(null, first);
    const middle = keyBetween(first, after);
    expect(after !== null && first !== null && after > first).toBe(true);
    expect(before !== null && first !== null && before < first).toBe(true);
    expect(middle !== null && first !== null && after !== null).toBe(true);
    if (middle !== null && first !== null && after !== null) {
      expect(middle > first && middle < after).toBe(true);
    }
  });

  it('作ったキーは 0-9A-Za-z だけで、64文字以内', () => {
    let k: string | null = null;
    for (let i = 0; i < 200; i++) {
      k = keyBetween(k, null);
      expect(k).not.toBeNull();
      expect(PATTERN.test(k ?? '')).toBe(true);
      expect((k ?? '').length).toBeLessThanOrEqual(SORT_KEY_MAX_LENGTH);
    }
  });

  it('前後が同じ・逆転しているときは作れない（null。呼び出し側が振り直す）', () => {
    const a = keyBetween(null, null) ?? '';
    expect(keyBetween(a, a)).toBeNull();
    const b = keyBetween(a, null) ?? '';
    expect(keyBetween(b, a)).toBeNull();
  });

  it('形式が不正なキーは作れない（null。例外にしない）', () => {
    expect(keyBetween('a10', null)).toBeNull(); // 末尾が 0 のキーは不正
    expect(keyBetween('', 'a1')).toBeNull();
  });

  it('同じ場所に入れ続けると 64 文字を超える前に null になり、振り直しへ進める', () => {
    // 先頭のキーと2番目のキーの間に、毎回「直前のキーの上」へ入れ続ける。
    const lower = keyBetween(null, null) ?? '';
    let upper = keyBetween(lower, null) ?? '';
    let reachedNull = false;
    for (let i = 0; i < 2000; i++) {
      const k = keyBetween(lower, upper);
      if (k === null) {
        reachedNull = true;
        break;
      }
      expect(k.length).toBeLessThanOrEqual(SORT_KEY_MAX_LENGTH);
      expect(k > lower && k < upper).toBe(true);
      upper = k;
    }
    expect(reachedNull).toBe(true);
  });
});

describe('evenKeys・rebalanceWithInsert（振り直し）', () => {
  it('n 枚分の均等なキーは昇順で、すべて異なる', () => {
    const keys = evenKeys(30);
    expect(keys).toHaveLength(30);
    expect(new Set(keys).size).toBe(30);
    expect([...keys].sort()).toEqual(keys);
    expect(keys.every((k) => PATTERN.test(k) && k.length <= SORT_KEY_MAX_LENGTH)).toBe(true);
  });

  it('動かすカードを index に挿入した順になる（他のカードの相対順は保つ）', () => {
    const others = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    for (const index of [0, 1, 2, 3]) {
      const plan = rebalanceWithInsert(others, index);
      const all = [...plan.others, { id: 'SELF', key: plan.self }].sort((x, y) =>
        compareByKey({ key: x.key, id: x.id }, { key: y.key, id: y.id }),
      );
      const expected = [...others.map((o) => o.id)];
      expected.splice(index, 0, 'SELF');
      expect(all.map((x) => x.id)).toEqual(expected);
    }
  });

  it('index が範囲外でも先頭・末尾に丸める。空の列は自分だけ', () => {
    expect(rebalanceWithInsert([], 0).others).toEqual([]);
    expect(rebalanceWithInsert([], 5).self).not.toBe('');
    const plan = rebalanceWithInsert([{ id: 'a' }], -1);
    expect(plan.self < (plan.others[0]?.key ?? '')).toBe(true);
    const plan2 = rebalanceWithInsert([{ id: 'a' }], 99);
    expect(plan2.self > (plan2.others[0]?.key ?? '')).toBe(true);
  });
});

describe('compareByKey', () => {
  it('キーの順、同じキーは ID の順', () => {
    expect(compareByKey({ key: 'a0', id: 'x' }, { key: 'a1', id: 'a' })).toBeLessThan(0);
    expect(compareByKey({ key: 'a1', id: 'b' }, { key: 'a1', id: 'a' })).toBeGreaterThan(0);
    expect(compareByKey({ key: 'a1', id: 'a' }, { key: 'a1', id: 'a' })).toBe(0);
    // 大文字は小文字より前（コードポイント順。COLLATE "C" と同じ）
    expect(compareByKey({ key: 'Zz', id: 'a' }, { key: 'a0', id: 'a' })).toBeLessThan(0);
  });
});

describe('keysAfter（末尾に n 個。CSV 取り込みの一括登録。RV5-012）', () => {
  it('末尾のキーがなければ先頭から、あれば後ろに昇順で n 個。0 個は空', () => {
    const first = keysAfter(null, 3);
    expect(first).toHaveLength(3);
    expect([...(first ?? [])].sort()).toEqual(first);
    const after = keysAfter('a0', 4);
    expect(after).toHaveLength(4);
    expect((after ?? []).every((k) => k > 'a0')).toBe(true);
    expect([...(after ?? [])].sort()).toEqual(after);
    expect(keysAfter('a0', 0)).toEqual([]);
  });

  it('作れないとき（形式が不正・64 文字を超える）は null（呼び出し側が列を振り直す）', () => {
    expect(keysAfter('!!', 2)).toBeNull();
    expect(keysAfter('a'.repeat(5), 1)).not.toBeNull();
    // 64 文字のキーの後ろは、65 文字以上になるので作れない。
    expect(keysAfter('z'.repeat(SORT_KEY_MAX_LENGTH), 1)).toBeNull();
  });
});
