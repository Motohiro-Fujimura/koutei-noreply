import { describe, expect, it } from 'vitest';
import { AppError } from '../http/app-error.js';
import {
  assertUniqueNames,
  needsTemporaryNames,
  planBulkReplace,
  type BulkRow,
} from './bulk-plan.js';

const row = (id: string, name: string, version = 1, deletedAt: Date | null = null): BulkRow => ({
  id,
  name,
  version,
  deletedAt,
});
const conflict = (r: BulkRow): AppError => new AppError('VERSION_CONFLICT', { detail: r.id });

function run(rows: BulkRow[], items: { id?: string; version?: number; name: string }[]) {
  return planBulkReplace({
    active: rows.filter((r) => r.deletedAt === null),
    referenced: new Map(rows.map((r) => [r.id, r])),
    items,
    conflict,
  });
}

function thrown(fn: () => unknown): AppError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AppError) return err;
  }
  throw new Error('AppError が投げられませんでした');
}

describe('planBulkReplace', () => {
  const a = row('a', 'A');
  const b = row('b', 'B');
  const c = row('c', 'C');

  it('一覧にない行は削除、残る行と新しい行には 1..n の位置を振る', () => {
    const plan = run(
      [a, b, c],
      [{ id: 'c', version: 1, name: 'C' }, { name: '新規' }, { id: 'a', version: 1, name: 'A2' }],
    );
    expect(plan.removed.map((r) => r.id)).toEqual(['b']);
    expect(plan.kept.map((k) => [k.row.id, k.position])).toEqual([
      ['c', 1],
      ['a', 3],
    ]);
    expect(plan.created.map((n) => [n.item.name, n.position])).toEqual([['新規', 2]]);
  });

  it('id の重複は 400（DUPLICATE）、存在しない id は 400（INVALID_REFERENCE）', () => {
    const dup = thrown(() =>
      run(
        [a],
        [
          { id: 'a', version: 1, name: 'A' },
          { id: 'a', version: 1, name: 'A' },
        ],
      ),
    );
    expect(dup.code).toBe('VALIDATION_FAILED');
    expect(dup.errors).toMatchObject([{ field: 'items[1].id', code: 'DUPLICATE' }]);
    const unknown = thrown(() => run([a], [{ id: 'zzz', version: 1, name: 'A' }]));
    expect(unknown.errors).toMatchObject([{ field: 'items[0].id', code: 'INVALID_REFERENCE' }]);
  });

  it('版番号の不一致・削除済みの行は 409（要求の先頭から）', () => {
    const mismatch = thrown(() =>
      run(
        [a, b],
        [
          { id: 'a', version: 1, name: 'A' },
          { id: 'b', version: 9, name: 'B' },
        ],
      ),
    );
    expect(mismatch.detail).toBe('b');
    const gone = row('g', 'G', 3, new Date());
    expect(thrown(() => run([a, gone], [{ id: 'g', version: 3, name: 'G' }])).code).toBe(
      'VERSION_CONFLICT',
    );
  });

  it('空の一覧は全件の削除になる', () => {
    expect(run([a, b], []).removed).toHaveLength(2);
  });
});

describe('assertUniqueNames', () => {
  it('重複した行すべてを項目つきの 409 DUPLICATE_VALUE にする。大文字小文字は別の名前', () => {
    expect(() => assertUniqueNames([{ name: 'a' }, { name: 'A' }])).not.toThrow();
    const err = thrown(() =>
      assertUniqueNames([{ name: 'a' }, { name: 'b' }, { name: 'a' }, { name: 'a' }]),
    );
    expect(err.code).toBe('DUPLICATE_VALUE');
    expect(err.errors?.map((e) => ('field' in e ? e.field : ''))).toEqual([
      'items[0].name',
      'items[2].name',
      'items[3].name',
    ]);
  });
});

describe('needsTemporaryNames', () => {
  const k = (id: string, from: string, to: string) => ({
    row: { id, name: from },
    item: { name: to },
  });
  it('入れ替え・連鎖は true、単純な改名・変更なしは false', () => {
    expect(needsTemporaryNames([k('1', 'A', 'B'), k('2', 'B', 'A')])).toBe(true);
    expect(needsTemporaryNames([k('1', 'A', 'B'), k('2', 'B', 'C')])).toBe(true);
    expect(needsTemporaryNames([k('1', 'A', 'X'), k('2', 'B', 'B')])).toBe(false);
    expect(needsTemporaryNames([k('1', 'A', 'A')])).toBe(false);
  });
});
