import { describe, expect, it } from 'vitest';
import { stateColor } from './stateColor';

describe('状態の色（設計 8.2）', () => {
  it('初期の5段階：灰・黄・青・紫・緑', () => {
    expect([1, 2, 3, 4, 5].map((i) => stateColor(i, 5).name)).toEqual([
      '灰',
      '黄',
      '青',
      '紫',
      '緑',
    ]);
  });

  it('先頭は灰、末尾は緑（2〜10個のすべて）', () => {
    for (let n = 2; n <= 10; n++) {
      expect(stateColor(1, n).name).toBe('灰');
      expect(stateColor(n, n).name).toBe('緑');
    }
  });

  it('個数が増えると色の割り当てが変わる（6個の3番目は橙、5個の3番目は青）', () => {
    expect(stateColor(3, 6).name).toBe('橙');
    expect(stateColor(3, 5).name).toBe('青');
  });

  it('10個のすべてに色がある。範囲外の入力でも落ちない', () => {
    expect(new Set(Array.from({ length: 10 }, (_, i) => stateColor(i + 1, 10).name)).size).toBe(10);
    expect(stateColor(0, 1).name).toBe('灰');
    expect(stateColor(99, 99).name).toBe('緑');
  });
});
