/**
 * SCR-15 の一覧（状態・区分）の下書きを、競合のあとの［閉じる］で最新に合わせる（RV2-001）。
 * - 利用者が変えていない項目（名前・完了扱い）は最新の値に置き換える。変えた項目は入力を残す。
 * - 利用者が削除した行は削除のまま。他の人が削除した行は、下書きからも外す。
 * - 他の人が追加した行は、末尾に足す。
 * - 並び順：利用者が並べ替えていなければ最新の順、並べ替えていれば利用者の順（新しい行は末尾）。
 * 保存のときの比べる基準は、呼び出し側が最新（latest）に更新する。
 */
export interface DraftRow {
  key: string;
  id: string | null;
  name: string;
  isDone: boolean;
  count: number | undefined;
}

export interface BaseItem {
  id: string;
  name: string;
  isDone?: boolean | undefined;
  version?: number | undefined;
  count?: number | undefined;
}

const toRow = (i: BaseItem): DraftRow => ({
  key: i.id,
  id: i.id,
  name: i.name,
  isDone: i.isDone ?? false,
  count: i.count,
});

export function rebaseDraft(
  oldBase: readonly BaseItem[],
  draft: readonly DraftRow[],
  latest: readonly BaseItem[],
): DraftRow[] {
  const oldById = new Map(oldBase.map((b) => [b.id, b]));
  const latestById = new Map(latest.map((l) => [l.id, l]));
  const draftIds = new Set(draft.flatMap((r) => (r.id ? [r.id] : [])));

  // 既存の行（最新にあるもの）：変えていない項目は最新、変えた項目は入力
  const merged = new Map<string, DraftRow>();
  for (const r of draft) {
    if (r.id === null) continue;
    const l = latestById.get(r.id);
    if (!l) continue; // 他の人が削除した
    const o = oldById.get(r.id);
    const nameChanged = o !== undefined && o.name.trim() !== r.name.trim();
    const doneChanged = o !== undefined && (o.isDone ?? false) !== r.isDone;
    merged.set(r.id, {
      ...toRow(l),
      name: nameChanged ? r.name : l.name,
      isDone: doneChanged ? r.isDone : (l.isDone ?? false),
    });
  }

  const added = draft.filter((r) => r.id === null);
  // 他の人が追加した行（古い基準になく、下書きにもない）
  const othersAdded = latest.filter((l) => !oldById.has(l.id) && !draftIds.has(l.id));

  const survivingOldOrder = oldBase.map((b) => b.id).filter((id) => draftIds.has(id));
  const draftExistingOrder = draft.flatMap((r) =>
    r.id !== null && latestById.has(r.id) ? [r.id] : [],
  );
  const userReordered =
    survivingOldOrder.filter((id) => latestById.has(id)).join() !== draftExistingOrder.join();

  const rows: DraftRow[] = [];
  if (userReordered) {
    for (const id of draftExistingOrder) {
      const row = merged.get(id);
      if (row) rows.push(row);
    }
  } else {
    // 最新の順。ただし利用者が削除した行（古い基準にあり、下書きにない）は入れない
    for (const l of latest) {
      const row = merged.get(l.id);
      if (row) rows.push(row);
    }
  }
  rows.push(...othersAdded.map(toRow));
  rows.push(...added);
  return rows;
}

/**
 * 利用者が下書きで削除した行のうち、他の人が（基準のあとに）変更したもの（RV2-016(b)）。
 * ［閉じる］のあと基準が最新になるため、次の保存は注意なしにその行を削除してしまう。呼び出し側が一覧の上で知らせる。
 * 返すのは最新の行。
 */
export function deletedButChanged(
  oldBase: readonly BaseItem[],
  draft: readonly DraftRow[],
  latest: readonly BaseItem[],
): BaseItem[] {
  const draftIds = new Set(draft.flatMap((r) => (r.id ? [r.id] : [])));
  const latestById = new Map(latest.map((l) => [l.id, l]));
  return oldBase.flatMap((o) => {
    if (draftIds.has(o.id)) return [];
    const l = latestById.get(o.id);
    if (!l) return [];
    const changed =
      l.name !== o.name ||
      (l.isDone ?? false) !== (o.isDone ?? false) ||
      (l.version !== undefined && o.version !== undefined && l.version !== o.version);
    return changed ? [l] : [];
  });
}
