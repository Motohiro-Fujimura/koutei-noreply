import { describe, expect, it } from 'vitest';
import { AppError } from '../http/app-error.js';
import { planReorder, type OrderRow } from './reorder.js';

const rows: OrderRow[] = [
  { id: 'a', version: 1, sortOrder: 1 },
  { id: 'b', version: 3, sortOrder: 2 },
  { id: 'c', version: 2, sortOrder: 4 }, // 削除で歯抜けになった番号
];

function mismatch(fn: () => unknown): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const e = err as AppError;
    expect(e.code).toBe('VALIDATION_FAILED');
    expect(e.errors).toEqual([expect.objectContaining({ field: 'items', code: 'ORDER_MISMATCH' })]);
    return;
  }
  throw new Error('例外が投げられていません');
}

describe('planReorder', () => {
  it('並びが同じでも、歯抜けの番号は連番に詰める（番号が変わる行だけ更新対象）', () => {
    const plan = planReorder(rows, [
      { id: 'a', version: 1 },
      { id: 'b', version: 3 },
      { id: 'c', version: 2 },
    ]);
    // c は 4 → 3 に詰まるので更新対象（連番にそろえる）
    expect(plan).toEqual({
      kind: 'ok',
      updates: [{ id: 'c', sortOrder: 3 }],
      ordered: ['a', 'b', 'c'],
    });
  });

  it('入れ替えると、番号が変わる行だけが更新対象', () => {
    const plan = planReorder(
      [
        { id: 'a', version: 1, sortOrder: 1 },
        { id: 'b', version: 1, sortOrder: 2 },
        { id: 'c', version: 1, sortOrder: 3 },
      ],
      [
        { id: 'a', version: 1 },
        { id: 'c', version: 1 },
        { id: 'b', version: 1 },
      ],
    );
    expect(plan).toEqual({
      kind: 'ok',
      updates: [
        { id: 'c', sortOrder: 2 },
        { id: 'b', sortOrder: 3 },
      ],
      ordered: ['a', 'c', 'b'],
    });
  });

  it('1件だけの一覧', () => {
    expect(planReorder([{ id: 'a', version: 1, sortOrder: 1 }], [{ id: 'a', version: 1 }])).toEqual(
      { kind: 'ok', updates: [], ordered: ['a'] },
    );
  });

  it('全件でない（不足）・知らない ID・重複は ORDER_MISMATCH', () => {
    mismatch(() => planReorder(rows, [{ id: 'a', version: 1 }]));
    mismatch(() =>
      planReorder(rows, [
        { id: 'a', version: 1 },
        { id: 'b', version: 3 },
        { id: 'x', version: 1 },
      ]),
    );
    mismatch(() =>
      planReorder(rows, [
        { id: 'a', version: 1 },
        { id: 'a', version: 1 },
        { id: 'b', version: 3 },
      ]),
    );
    mismatch(() =>
      planReorder(rows, [
        { id: 'a', version: 1 },
        { id: 'b', version: 3 },
        { id: 'c', version: 2 },
        { id: 'a', version: 1 },
      ]),
    );
  });

  it('空の要求は、現在が空でなければ ORDER_MISMATCH。両方空なら何もしない', () => {
    mismatch(() => planReorder(rows, []));
    expect(planReorder([], [])).toEqual({ kind: 'ok', updates: [], ordered: [] });
  });

  it('版番号が1つでも違えば conflict（最初に違った行）。並びの検査の後', () => {
    expect(
      planReorder(rows, [
        { id: 'a', version: 1 },
        { id: 'b', version: 2 },
        { id: 'c', version: 1 },
      ]),
    ).toEqual({ kind: 'conflict', id: 'b' });
    // 並びの不一致は版の違いより先
    mismatch(() => planReorder(rows, [{ id: 'a', version: 99 }]));
  });
});
