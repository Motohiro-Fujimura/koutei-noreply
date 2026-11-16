import { describe, expect, it } from 'vitest';
import { findGone, mergeGone } from './stickyRows';

const row = (id: string) => ({ id });

describe('条件から外れた行の保持（設計 7.6.5）', () => {
  it('取り直しで消えた行を、元の位置の情報つきで見つける', () => {
    const gone = findGone([row('a'), row('b'), row('c')], [row('a'), row('c')], new Set());
    expect(gone).toEqual([{ row: row('b'), index: 1, reason: 'filter' }]);
  });

  it('削除された行は理由を「削除」にする', () => {
    const gone = findGone([row('a'), row('b')], [row('a')], new Set(['b']));
    expect(gone[0]?.reason).toBe('deleted');
  });

  it('消えていない行は何も返さない', () => {
    expect(findGone([row('a')], [row('a'), row('z')], new Set())).toEqual([]);
  });

  it('前から残していた行は、まだ戻っていなければ理由を保ったまま残る', () => {
    const first = findGone([row('a'), row('b')], [row('a')], new Set(['b']));
    // 次の取り直しの前に表示していた行には、残していた行 b も含まれる
    const second = findGone([row('a'), row('b')], [row('a')], new Set(), first);
    expect(second).toEqual([{ row: row('b'), index: 1, reason: 'deleted' }]);
  });

  it('差し込み：外れた行を元の位置に戻す（位置は行数で切る）', () => {
    const gone = [
      { row: row('x'), index: 1, reason: 'filter' as const },
      { row: row('y'), index: 99, reason: 'deleted' as const },
    ];
    const { items, reasons } = mergeGone([row('a'), row('b')], gone);
    expect(items.map((r) => r.id)).toEqual(['a', 'x', 'b', 'y']);
    expect(reasons.get('x')).toBe('filter');
    expect(reasons.get('y')).toBe('deleted');
  });

  it('差し込み：取り直しで戻ってきた行は印を付けず、二重にもしない', () => {
    const gone = [{ row: row('b'), index: 1, reason: 'filter' as const }];
    const { items, reasons } = mergeGone([row('a'), row('b')], gone);
    expect(items.map((r) => r.id)).toEqual(['a', 'b']);
    expect(reasons.size).toBe(0);
  });
});
