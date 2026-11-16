import { describe, expect, it } from 'vitest';
import {
  applyMove,
  findCard,
  isNoop,
  neighborsAfterMove,
  relativeIndex,
  revertMove,
} from './kanbanOps';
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
  progress: 10,
});
const col = (id: string, cards: string[], isDone = false): KanbanColumn => ({
  status: { id, name: id, isDone, sortOrder: 1 },
  count: cards.length,
  cards: cards.map(card),
});
const ids = (c: KanbanColumn | undefined) => c?.cards.map((x) => x.id);

const board = () => [col('s1', ['a', 'b', 'c']), col('s2', ['d']), col('s3', [], true)];

describe('かんばんの盤の操作', () => {
  it('別の列の指定の位置へ移し、件数を合わせる。元の盤は変えない', () => {
    const b = board();
    const next = applyMove(b, 'b', 1, 0);
    expect(ids(next[0])).toEqual(['a', 'c']);
    expect(ids(next[1])).toEqual(['b', 'd']);
    expect(next.map((c) => c.count)).toEqual([2, 2, 0]);
    expect(ids(b[0])).toEqual(['a', 'b', 'c']);
  });
  it('同じ列の中の並べ替え（抜いた後の位置で指定）', () => {
    const next = applyMove(board(), 'a', 0, 2);
    expect(ids(next[0])).toEqual(['b', 'c', 'a']);
    expect(next[0]?.count).toBe(3);
  });
  it('完了扱いの列へ置くと進捗率は100', () => {
    const next = applyMove(board(), 'a', 2, 0);
    expect(next[2]?.cards[0]?.progress).toBe(100);
    expect(next[0]?.cards.find((c) => c.id === 'b')?.progress).toBe(10);
  });
  it('範囲外の位置は端に丸める', () => {
    expect(ids(applyMove(board(), 'a', 1, 99)[1])).toEqual(['d', 'a']);
  });
  it('前後のカード（API の afterTaskId・beforeTaskId）', () => {
    const b = board();
    expect(neighborsAfterMove(b, 'a', 1, 0)).toEqual({ beforeTaskId: 'd' });
    expect(neighborsAfterMove(b, 'a', 1, 1)).toEqual({ afterTaskId: 'd' });
    expect(neighborsAfterMove(b, 'a', 2, 0)).toEqual({});
    expect(neighborsAfterMove(b, 'a', 0, 1)).toEqual({ afterTaskId: 'b', beforeTaskId: 'c' });
  });
  it('位置が変わらない動きを見分ける', () => {
    const b = board();
    expect(isNoop(b, 'b', 0, 1)).toBe(true);
    expect(isNoop(b, 'b', 0, 0)).toBe(false);
    expect(isNoop(b, 'b', 1, 0)).toBe(false);
  });
  it('先頭・1つ上・1つ下・末尾', () => {
    const b = board();
    expect(relativeIndex(b, 'b', 'top')).toBe(0);
    expect(relativeIndex(b, 'b', 'up')).toBe(0);
    expect(relativeIndex(b, 'b', 'down')).toBe(2);
    expect(relativeIndex(b, 'b', 'bottom')).toBe(2);
    expect(relativeIndex(b, 'zzz', 'top')).toBeNull();
  });
  it('失敗した移動はそのカードだけ戻す：重なった別のカードの成功は残る（RV3-005）', () => {
    const original = board()[0]?.cards[0] as KanbanCard; // a（未対応の先頭）
    // a を完了へ、続けて d を未対応の末尾へ（どちらも楽観的に反映済み）
    let b = applyMove(board(), 'a', 2, 0);
    b = applyMove(b, 'd', 0, 2);
    // a だけが失敗：d は未対応の末尾のまま、a は元の位置・元の進捗率に戻る
    const reverted = revertMove(b, original, 0, 0);
    expect(ids(reverted[0])).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(reverted[2])).toEqual([]);
    expect(reverted[0]?.cards[0]?.progress).toBe(10);
    expect(reverted.map((c) => c.count)).toEqual([4, 0, 0]);
  });
  it('findCard', () => {
    expect(findCard(board(), 'd')).toEqual({ col: 1, index: 0 });
    expect(findCard(board(), 'x')).toBeNull();
  });
});
