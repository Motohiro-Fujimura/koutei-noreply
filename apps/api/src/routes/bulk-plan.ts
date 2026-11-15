/**
 * 状態・区分の一括保存（#65・#66。RV2-002）の共通の計画。DB には触れない純粋な関数。
 * 要求は「望ましい一覧の全体を表示順に」。既存の行は id と版番号つき、新しい行は id なし。
 *  - 要求にない有効な行は削除する（removed）
 *  - 並び順は 1..n（position）
 * 検査の順序（API v0.9）：入力（id の重複 400 DUPLICATE）→ 存在しない id（400）→ 版番号・削除済み（409 VERSION_CONFLICT。要求の先頭から）。
 * 数・使用中・完了扱い・名前の重複は、各 API の規則とともに呼び出し側が続けて検査する。
 */
import { fieldError } from '@app/shared';
import { AppError } from '../http/app-error.js';

export interface BulkRow {
  id: string;
  version: number;
  name: string;
  deletedAt: Date | null;
}

export interface BulkItem {
  id?: string | undefined;
  version?: number | undefined;
  name: string;
}

export interface BulkPlan<R extends BulkRow, I extends BulkItem> {
  /** 要求にない有効な行（論理削除する）。 */
  removed: R[];
  /** 残る行。`position` は 1 からの並び順。 */
  kept: { row: R; item: I; position: number }[];
  /** 新しい行。 */
  created: { item: I; position: number }[];
}

function invalidItems(field: string, code: 'DUPLICATE' | 'INVALID_REFERENCE'): AppError {
  return new AppError('VALIDATION_FAILED', {
    detail: '一覧の内容を確認してください。最新の一覧を読み込み直してください。',
    errors: [fieldError(field, code)],
  });
}

export function planBulkReplace<R extends BulkRow, I extends BulkItem>(p: {
  /** 現在の有効な行。 */
  active: readonly R[];
  /** 要求の id に当たる行（削除済みを含む）。 */
  referenced: ReadonlyMap<string, R>;
  items: readonly I[];
  /** 版番号の不一致・削除済みの 409（最新の内容つき）を作る。 */
  conflict: (row: R) => AppError;
}): BulkPlan<R, I> {
  const seen = new Set<string>();
  p.items.forEach((item, i) => {
    if (item.id === undefined) return;
    if (seen.has(item.id)) throw invalidItems(`items[${i}].id`, 'DUPLICATE');
    seen.add(item.id);
  });
  p.items.forEach((item, i) => {
    if (item.id !== undefined && !p.referenced.has(item.id)) {
      throw invalidItems(`items[${i}].id`, 'INVALID_REFERENCE');
    }
  });

  const kept: BulkPlan<R, I>['kept'] = [];
  const created: BulkPlan<R, I>['created'] = [];
  p.items.forEach((item, index) => {
    const position = index + 1;
    if (item.id === undefined) {
      created.push({ item, position });
      return;
    }
    const row = p.referenced.get(item.id);
    if (row === undefined) return; // 上で弾いている
    if (row.deletedAt !== null || row.version !== item.version) throw p.conflict(row);
    kept.push({ row, item, position });
  });

  const keptIds = new Set(kept.map((k) => k.row.id));
  const removed = p.active.filter((r) => !keptIds.has(r.id));
  return { removed, kept, created };
}

/** 名前の重複（完全一致。DB の一意索引と同じ）を、重複した行すべての項目つきの 409 にする。 */
export function assertUniqueNames(items: readonly { name: string }[]): void {
  const firstAt = new Map<string, number>();
  const dups = new Set<number>();
  items.forEach((item, i) => {
    const first = firstAt.get(item.name);
    if (first === undefined) firstAt.set(item.name, i);
    else {
      dups.add(first);
      dups.add(i);
    }
  });
  if (dups.size === 0) return;
  throw new AppError('DUPLICATE_VALUE', {
    errors: [...dups].sort((a, b) => a - b).map((i) => fieldError(`items[${i}].name`, 'DUPLICATE')),
  });
}

/**
 * 名前を付け替えるとき、更新の途中で一意索引（行ごとに即時に検査される）に当たるか。
 * ある行の新しい名前が、別の残る行の今の名前と同じなら true（A↔B の入れ替え、A→B と B→C の連鎖）。
 */
export function needsTemporaryNames(
  kept: readonly { row: { id: string; name: string }; item: { name: string } }[],
): boolean {
  const current = new Map(kept.map((k) => [k.row.name, k.row.id]));
  return kept.some((k) => {
    if (k.item.name === k.row.name) return false;
    const owner = current.get(k.item.name);
    return owner !== undefined && owner !== k.row.id;
  });
}
