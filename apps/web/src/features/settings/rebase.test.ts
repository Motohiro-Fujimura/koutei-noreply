import { describe, expect, it } from 'vitest';
import { rebaseDraft, type BaseItem, type DraftRow } from './rebase';

const item = (id: string, name: string, isDone = false): BaseItem => ({ id, name, isDone });
const row = (
  id: string | null,
  name: string,
  isDone = false,
  key = id ?? `new-${name}`,
): DraftRow => ({
  key,
  id,
  name,
  isDone,
  count: undefined,
});

const OLD = [item('a', 'A'), item('b', 'B'), item('c', 'C', true)];

describe('rebaseDraft（競合の［閉じる］のあと。RV2-001）', () => {
  it('変えていない項目は最新、変えた項目は入力を残す', () => {
    const draft = [row('a', 'A'), row('b', '自分のB'), row('c', 'C', true)];
    const latest = [item('a', '他人のA'), item('b', '他人のB'), item('c', 'C', false)];
    const out = rebaseDraft(OLD, draft, latest);
    expect(out.map((r) => [r.id, r.name, r.isDone])).toEqual([
      ['a', '他人のA', false],
      ['b', '自分のB', false],
      ['c', 'C', false],
    ]);
  });

  it('利用者が削除した行は削除のまま、他の人が削除した行は外す、他の人が追加した行は末尾に足す', () => {
    const draft = [row('a', 'A'), row('c', 'C', true), row(null, '自分の追加')];
    const latest = [item('a', 'A'), item('b', 'B'), item('d', '他人の追加'), item('c', 'C', true)];
    const out = rebaseDraft(OLD, draft, latest);
    expect(out.map((r) => r.name)).toEqual(['A', 'C', '他人の追加', '自分の追加']);
    const gone = rebaseDraft(
      OLD,
      [row('a', 'A'), row('b', 'B'), row('c', 'C', true)],
      [item('a', 'A'), item('c', 'C', true)],
    );
    expect(gone.map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('並べ替えていなければ最新の順、並べ替えていれば利用者の順', () => {
    const latest = [item('c', 'C', true), item('a', 'A'), item('b', 'B')];
    const notMoved = rebaseDraft(OLD, [row('a', 'A'), row('b', 'B'), row('c', 'C', true)], latest);
    expect(notMoved.map((r) => r.id)).toEqual(['c', 'a', 'b']);
    const moved = rebaseDraft(OLD, [row('b', 'B'), row('a', 'A'), row('c', 'C', true)], latest);
    expect(moved.map((r) => r.id)).toEqual(['b', 'a', 'c']);
  });
});
