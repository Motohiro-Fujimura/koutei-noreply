import { describe, expect, it } from 'vitest';
import { moveItem } from './reorder';

describe('moveItem', () => {
  it('前後に動かす。元の配列は変えない', () => {
    const src = ['a', 'b', 'c'];
    expect(moveItem(src, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(src, 2, 0)).toEqual(['c', 'a', 'b']);
    expect(src).toEqual(['a', 'b', 'c']);
  });

  it('範囲外・同じ位置は何も変えない', () => {
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], -1, 0)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });
});
