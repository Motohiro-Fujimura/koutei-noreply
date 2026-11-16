/**
 * かんばんの盤（列とカード）の純粋な操作（設計 7.7.5）。画面の楽観的な更新・ドラッグ（dnd-kit）の
 * 途中の盤・◀▶・⋮ メニューが、すべてここの関数を通る（試験しやすいように、状態を持たない）。
 */
import type { KanbanCard, KanbanColumn } from './types';

export interface Position {
  col: number;
  index: number;
}

export function findCard(columns: readonly KanbanColumn[], id: string): Position | null {
  for (let col = 0; col < columns.length; col++) {
    const index = columns[col]?.cards.findIndex((c) => c.id === id) ?? -1;
    if (index >= 0) return { col, index };
  }
  return null;
}

/**
 * カードを別の列（または同じ列の別の位置）へ動かした新しい盤。`toIndex` は、動かすカードを抜いた後の列での挿入位置。
 * 範囲外は端に丸める。完了扱いの列へ移すと進捗率は100（REQ-019）。元の盤は変えない。
 */
export function applyMove(
  columns: readonly KanbanColumn[],
  cardId: string,
  toCol: number,
  toIndex: number,
): KanbanColumn[] {
  const from = findCard(columns, cardId);
  const target = columns[toCol];
  if (!from || !target) return [...columns];
  const card = columns[from.col]?.cards[from.index];
  if (!card) return [...columns];
  const next = columns.map((c) => ({ ...c, cards: c.cards.filter((x) => x.id !== cardId) }));
  const col = next[toCol];
  if (!col) return [...columns];
  const at = Math.min(Math.max(toIndex, 0), col.cards.length);
  const moved: KanbanCard = target.status.isDone ? { ...card, progress: 100 } : card;
  col.cards.splice(at, 0, moved);
  return next.map((c, i) => {
    const delta = (i === toCol ? 1 : 0) - (i === from.col ? 1 : 0);
    return delta === 0 ? c : { ...c, count: c.count + delta };
  });
}

/** 動かした後の位置の前後のカード。API の `afterTaskId`（直前）・`beforeTaskId`（直後）に使う */
export function neighborsAfterMove(
  columns: readonly KanbanColumn[],
  cardId: string,
  toCol: number,
  toIndex: number,
): { afterTaskId?: string; beforeTaskId?: string } {
  const rest = (columns[toCol]?.cards ?? []).filter((c) => c.id !== cardId);
  const at = Math.min(Math.max(toIndex, 0), rest.length);
  const out: { afterTaskId?: string; beforeTaskId?: string } = {};
  const prev = rest[at - 1];
  const nextCard = rest[at];
  if (prev) out.afterTaskId = prev.id;
  if (nextCard) out.beforeTaskId = nextCard.id;
  return out;
}

/** 位置が変わらない動きか（同じ列で、同じ並び） */
export function isNoop(
  columns: readonly KanbanColumn[],
  cardId: string,
  toCol: number,
  toIndex: number,
): boolean {
  const from = findCard(columns, cardId);
  if (!from) return true;
  const len = columns[toCol]?.cards.filter((c) => c.id !== cardId).length ?? 0;
  const at = Math.min(Math.max(toIndex, 0), len);
  return from.col === toCol && from.index === at;
}

/** 行き先（列内の位置）の指定：先頭・1つ上・1つ下・末尾（⋮ メニュー） */
export function relativeIndex(
  columns: readonly KanbanColumn[],
  cardId: string,
  where: 'top' | 'up' | 'down' | 'bottom',
): number | null {
  const pos = findCard(columns, cardId);
  const len = columns[pos?.col ?? 0]?.cards.length ?? 0;
  if (!pos) return null;
  switch (where) {
    case 'top':
      return 0;
    case 'up':
      return Math.max(0, pos.index - 1);
    case 'down':
      return Math.min(len - 1, pos.index + 1);
    case 'bottom':
      return len - 1;
  }
}

/**
 * 失敗した移動を、そのカードだけ元へ戻す（RV3-005）。ほかのカードの成功した移動は巻き込まない。
 * `original` は動かす前のカード（進捗率も元に戻る）、`col`・`index` は動かす前の位置。
 */
export function revertMove(
  columns: readonly KanbanColumn[],
  original: KanbanCard,
  col: number,
  index: number,
): KanbanColumn[] {
  return applyMove(columns, original.id, col, index).map((c) => ({
    ...c,
    cards: c.cards.map((x) => (x.id === original.id ? original : x)),
  }));
}
