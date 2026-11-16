/**
 * かんばんのドラッグ（dnd-kit。ADR-008）で使う、状態を持たない計算（設計 7.7.5）。
 * 行き先の決め方・キーボードの座標・読み上げの位置をここに集め、jsdom でも試験できるようにする
 * （実際のポインターのドラッグは jsdom では動かせない）。
 */
import type { KeyboardCoordinateGetter } from '@dnd-kit/core';
import { findCard } from './kanbanOps';
import type { KanbanColumn } from './types';

const COLUMN_PREFIX = 'col:';

/** 列の ID（カードの ID と区別する。列は「置き場」だけで、つかめない） */
export const columnDroppableId = (statusId: string): string => `${COLUMN_PREFIX}${statusId}`;
export const isColumnDroppableId = (id: string | number): boolean =>
  typeof id === 'string' && id.startsWith(COLUMN_PREFIX);

export interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface DropTarget {
  col: number;
  /** 動かすカードを抜いた後の列での挿入位置（`applyMove` の `toIndex`） */
  index: number;
}

/**
 * ドラッグ中に、カード（または列）の上へ来たときの行き先（`board` はいま描いている盤）。
 * - 列の上：その列の末尾
 * - 同じ列のカードの上：そのカードの場所に入る（並べ替えの標準の動き）
 * - 別の列のカードの上：そのカードの前。ただし、つかんだカードの上端がそのカードの中心より下なら後ろ（7.7.5）
 */
export function dropTargetFromOver(
  board: readonly KanbanColumn[],
  activeId: string,
  overId: string,
  geometry: { activeTop: number | null; overTop: number; overHeight: number } | null,
): DropTarget | null {
  const from = findCard(board, activeId);
  if (!from) return null;
  if (isColumnDroppableId(overId)) {
    const col = board.findIndex((c) => columnDroppableId(c.status.id) === overId);
    const target = board[col];
    if (!target) return null;
    return { col, index: target.cards.filter((c) => c.id !== activeId).length };
  }
  if (overId === activeId) return null;
  const over = findCard(board, overId);
  if (!over) return null;
  if (over.col === from.col) return { col: over.col, index: over.index };
  const rest = (board[over.col]?.cards ?? []).filter((c) => c.id !== activeId);
  const at = rest.findIndex((c) => c.id === overId);
  const below =
    geometry !== null &&
    geometry.activeTop !== null &&
    geometry.activeTop > geometry.overTop + geometry.overHeight / 2;
  return { col: over.col, index: at + (below ? 1 : 0) };
}

const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

/**
 * キーボードで動かすときの、つかんだカードの次の座標（左上）。列を意識する：
 * ← →＝隣の列の、いまの高さにいちばん近いカードの前（空の列なら列の先頭）、↑ ↓＝同じ列の1つ上・1つ下。
 * 動かせない（端）ときは undefined。
 */
export function keyboardTarget(
  board: readonly KanbanColumn[],
  activeId: string,
  code: string,
  rects: ReadonlyMap<string | number, RectLike>,
  collision: RectLike,
): { x: number; y: number } | undefined {
  const pos = findCard(board, activeId);
  if (!pos) return undefined;
  if (code === 'ArrowUp' || code === 'ArrowDown') {
    const down = code === 'ArrowDown';
    const neighbor = board[pos.col]?.cards[pos.index + (down ? 1 : -1)];
    const rect = neighbor ? rects.get(neighbor.id) : undefined;
    if (!rect) return undefined;
    // 下へは、つかんだカードの下端を相手の下端に合わせる（相手の中心を越える）
    return { x: rect.left, y: down ? rect.top + rect.height - collision.height : rect.top };
  }
  if (code === 'ArrowLeft' || code === 'ArrowRight') {
    const target = board[pos.col + (code === 'ArrowRight' ? 1 : -1)];
    if (!target) return undefined;
    const centerY = collision.top + collision.height / 2;
    let best: RectLike | undefined;
    let bestGap = Infinity;
    for (const c of target.cards) {
      const r = rects.get(c.id);
      if (!r) continue;
      const gap = Math.abs(r.top + r.height / 2 - centerY);
      if (gap < bestGap) {
        best = r;
        bestGap = gap;
      }
    }
    const rect = best ?? rects.get(columnDroppableId(target.status.id));
    return rect ? { x: rect.left, y: rect.top } : undefined;
  }
  return undefined;
}

/** dnd-kit の `KeyboardSensor` に渡す座標の関数。`getBoard` は、いま描いている盤を返す */
export function createKeyboardCoordinates(
  getBoard: () => readonly KanbanColumn[],
): KeyboardCoordinateGetter {
  return (event, { context: { active, droppableRects, collisionRect } }) => {
    if (!ARROWS.includes(event.code)) return undefined;
    event.preventDefault();
    if (!active || !collisionRect) return undefined;
    return keyboardTarget(getBoard(), String(active.id), event.code, droppableRects, collisionRect);
  };
}
