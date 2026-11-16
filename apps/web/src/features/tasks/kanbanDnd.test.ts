import { describe, expect, it } from 'vitest';
import {
  columnDroppableId,
  dropTargetFromOver,
  isColumnDroppableId,
  keyboardTarget,
  type RectLike,
} from './kanbanDnd';
import type { KanbanCard, KanbanColumn } from './types';

const card = (id: string): KanbanCard => ({
  id,
  version: 1,
  project: { id: 'p', name: 'P', isArchived: false },
  category: { id: 'c', name: 'C' },
  name: id,
  plannedEndDate: null,
  plannedAssignee: null,
  actualAssignee: null,
  plannedHours: null,
  actualHours: null,
  hoursVariance: null,
  progress: 0,
});
const col = (id: string, cards: string[]): KanbanColumn => ({
  status: { id, name: id, isDone: false, sortOrder: 1 },
  count: cards.length,
  cards: cards.map(card),
});
const board = () => [col('s1', ['a', 'b', 'c']), col('s2', ['d', 'e']), col('s3', [])];

describe('ドラッグの行き先（設計 7.7.5）', () => {
  it('列の上：その列の末尾（空の列も）', () => {
    expect(dropTargetFromOver(board(), 'a', columnDroppableId('s2'), null)).toEqual({
      col: 1,
      index: 2,
    });
    expect(dropTargetFromOver(board(), 'a', columnDroppableId('s3'), null)).toEqual({
      col: 2,
      index: 0,
    });
    // 自分の列の末尾は、自分を除いた件数
    expect(dropTargetFromOver(board(), 'a', columnDroppableId('s1'), null)).toEqual({
      col: 0,
      index: 2,
    });
  });
  it('同じ列の中：下へ動かすと over の後ろ、上へ動かすと over の前（RV3-011 ⑥）', () => {
    // a を c の上へ → [b, c, a]
    expect(dropTargetFromOver(board(), 'a', 'c', null)).toEqual({ col: 0, index: 2 });
    // c を a の上へ → [c, a, b]
    expect(dropTargetFromOver(board(), 'c', 'a', null)).toEqual({ col: 0, index: 0 });
    // 1つ隣
    expect(dropTargetFromOver(board(), 'a', 'b', null)).toEqual({ col: 0, index: 1 });
    // 自分の上は動かない
    expect(dropTargetFromOver(board(), 'a', 'a', null)).toBeNull();
  });
  it('別の列のカードの上：前。つかんだカードの上端が中心より下なら後ろ', () => {
    expect(dropTargetFromOver(board(), 'a', 'e', null)).toEqual({ col: 1, index: 1 });
    expect(
      dropTargetFromOver(board(), 'a', 'e', { activeTop: 10, overTop: 0, overHeight: 100 }),
    ).toEqual({ col: 1, index: 1 });
    expect(
      dropTargetFromOver(board(), 'a', 'e', { activeTop: 60, overTop: 0, overHeight: 100 }),
    ).toEqual({ col: 1, index: 2 });
  });
  it('列の ID の判定・知らない ID は null', () => {
    expect(isColumnDroppableId(columnDroppableId('s1'))).toBe(true);
    expect(isColumnDroppableId('a')).toBe(false);
    expect(dropTargetFromOver(board(), 'zzz', 'a', null)).toBeNull();
    expect(dropTargetFromOver(board(), 'a', 'zzz', null)).toBeNull();
  });
});

describe('キーボードの座標（列を意識する。RV3-011 ⑤）', () => {
  // 列 0：a(0) b(100) c(200)、列 1：d(0) e(100)、列 2：空。1枚の高さは 90
  const rects = new Map<string | number, RectLike>([
    ['a', { left: 0, top: 0, width: 200, height: 90 }],
    ['b', { left: 0, top: 100, width: 200, height: 90 }],
    ['c', { left: 0, top: 200, width: 200, height: 90 }],
    ['d', { left: 250, top: 0, width: 200, height: 90 }],
    ['e', { left: 250, top: 100, width: 200, height: 90 }],
    [columnDroppableId('s3'), { left: 500, top: 0, width: 200, height: 400 }],
  ]);
  const collision = (id: string): RectLike => rects.get(id) as RectLike;

  it('↓：同じ列の1つ下の下端に合わせる。末尾では動かない', () => {
    expect(keyboardTarget(board(), 'a', 'ArrowDown', rects, collision('a'))).toEqual({
      x: 0,
      y: 100,
    });
    expect(keyboardTarget(board(), 'c', 'ArrowDown', rects, collision('c'))).toBeUndefined();
  });
  it('↑：同じ列の1つ上の位置。先頭では動かない', () => {
    expect(keyboardTarget(board(), 'c', 'ArrowUp', rects, collision('c'))).toEqual({
      x: 0,
      y: 100,
    });
    expect(keyboardTarget(board(), 'a', 'ArrowUp', rects, collision('a'))).toBeUndefined();
  });
  it('→ ←：隣の列の、いまの高さにいちばん近いカードの前。端の列では動かない', () => {
    expect(keyboardTarget(board(), 'b', 'ArrowRight', rects, collision('b'))).toEqual({
      x: 250,
      y: 100,
    });
    expect(keyboardTarget(board(), 'a', 'ArrowRight', rects, collision('a'))).toEqual({
      x: 250,
      y: 0,
    });
    expect(keyboardTarget(board(), 'a', 'ArrowLeft', rects, collision('a'))).toBeUndefined();
    expect(keyboardTarget(board(), 'e', 'ArrowLeft', rects, collision('e'))).toEqual({
      x: 0,
      y: 100,
    });
  });
  it('→：空の列は列の先頭へ。矢印以外は何もしない', () => {
    const b = [col('s1', ['a']), col('s3', [])];
    expect(keyboardTarget(b, 'a', 'ArrowRight', rects, collision('a'))).toEqual({ x: 500, y: 0 });
    expect(keyboardTarget(board(), 'a', 'Space', rects, collision('a'))).toBeUndefined();
  });
});
