/**
 * 一覧（SCR-06）で、他の利用者の変更で並べ替え・絞り込みの結果から外れた行（設計 7.6.5）。
 * 読んでいる最中に行が消えないよう、利用者が操作するまで消さずに、元の位置に「条件に合わなくなりました」の印を付けて残す。
 * 削除された行も同じ（印は「削除されました」）。
 */
export interface GoneRow<T> {
  row: T;
  /** 外れる前の位置（0 始まり） */
  index: number;
  reason: 'filter' | 'deleted';
}

/**
 * 取り直しの前に表示していた行（`prev`）のうち、取り直したあとの行（`next`）にない行を求める。
 * 前に残していた行（`prev` に含まれる）も、まだ戻っていなければそのまま残る。
 */
export function findGone<T extends { id: string }>(
  prev: readonly T[],
  next: readonly T[],
  deletedIds: ReadonlySet<string>,
  previouslyGone: readonly GoneRow<T>[] = [],
): GoneRow<T>[] {
  const nextIds = new Set(next.map((r) => r.id));
  const was = new Map(previouslyGone.map((g) => [g.row.id, g]));
  const out: GoneRow<T>[] = [];
  prev.forEach((row, index) => {
    if (nextIds.has(row.id)) return;
    const old = was.get(row.id);
    out.push({
      row,
      index,
      reason: old?.reason === 'deleted' || deletedIds.has(row.id) ? 'deleted' : 'filter',
    });
  });
  return out;
}

/** 取り直した行に、外れた行を元の位置へ差し込む（位置は上限で切る）。戻ってきた行は差し込まない */
export function mergeGone<T extends { id: string }>(
  loaded: readonly T[],
  gone: readonly GoneRow<T>[],
): { items: T[]; reasons: ReadonlyMap<string, GoneRow<T>['reason']> } {
  const loadedIds = new Set(loaded.map((r) => r.id));
  const pending = gone.filter((g) => !loadedIds.has(g.row.id)).sort((a, b) => a.index - b.index);
  const items = [...loaded];
  const reasons = new Map<string, GoneRow<T>['reason']>();
  for (const g of pending) {
    items.splice(Math.min(g.index, items.length), 0, g.row);
    reasons.set(g.row.id, g.reason);
  }
  return { items, reasons };
}
