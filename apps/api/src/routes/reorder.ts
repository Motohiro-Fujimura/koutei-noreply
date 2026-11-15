/**
 * 並べ替え（#30 工程・#47 状態・#51 区分）の共通の計画。DB には触れない純粋な関数。
 * 要求は「現在の有効な全件を新しい順に、各行の版番号つきで」（API 4.3・4.7）：
 *  - 全件・重複なしでなければ 400 ORDER_MISMATCH（items の項目）
 *  - 版番号が1つでも違えば 409 VERSION_CONFLICT（呼び出し側が最新の内容を付けて返す）
 *  - 新しい並びは 1 からの連番。番号が変わる行だけを更新対象にする（版番号を上げるのは変わった行だけ）
 */
import { fieldError } from '@app/shared';
import { AppError } from '../http/app-error.js';

export interface OrderRow {
  id: string;
  version: number;
  sortOrder: number;
}

export type ReorderPlan =
  | { kind: 'ok'; updates: { id: string; sortOrder: number }[]; ordered: string[] }
  | { kind: 'conflict'; id: string };

function orderMismatch(): AppError {
  return new AppError('VALIDATION_FAILED', {
    detail: '並べ替えの対象が、現在の一覧と一致しません。最新の一覧を読み込んでください。',
    errors: [fieldError('items', 'ORDER_MISMATCH')],
  });
}

export function planReorder(
  current: readonly OrderRow[],
  items: readonly { id: string; version: number }[],
): ReorderPlan {
  const byId = new Map(current.map((r) => [r.id, r]));
  const seen = new Set<string>();
  for (const item of items) {
    if (!byId.has(item.id) || seen.has(item.id)) throw orderMismatch();
    seen.add(item.id);
  }
  if (seen.size !== byId.size) throw orderMismatch();

  for (const item of items) {
    if (byId.get(item.id)?.version !== item.version) return { kind: 'conflict', id: item.id };
  }

  const updates: { id: string; sortOrder: number }[] = [];
  items.forEach((item, index) => {
    const sortOrder = index + 1;
    if (byId.get(item.id)?.sortOrder !== sortOrder) updates.push({ id: item.id, sortOrder });
  });
  return { kind: 'ok', updates, ordered: items.map((i) => i.id) };
}
