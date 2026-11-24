import { describe, expect, it } from 'vitest';
import { deletedButChanged, rebaseDraft, type BaseItem, type DraftRow } from './rebase';

const item = (id: string, name: string, isDone?: boolean, version?: number): BaseItem => ({
  id,
  name,
  isDone,
  version,
});
const row = (id: string | null, name: string, isDone = false): DraftRow => ({
  key: id ?? `new-${name}`,
  id,
  name,
  isDone,
  count: undefined,
});

// [TC-C06] 競合のあとの下書きの再構成（RV2-001・RV2-016）：分岐の境界・並べ替え・追加・削除
describe('rebaseDraft：境界', () => {
  const OLD = [item('a', 'A'), item('b', 'B'), item('c', 'C', true)];

  it('[TC-C06a] 名前の前後の空白だけの違いは「変えた」とみなさない。isDone 未指定は false 扱い', () => {
    const out = rebaseDraft(
      OLD,
      [row('a', ' A '), row('b', 'B'), row('c', 'C', true)],
      [item('a', '他人のA'), item('b', 'B'), item('c', 'C')],
    );
    expect(out.map((r) => [r.id, r.name, r.isDone])).toEqual([
      ['a', '他人のA', false],
      ['b', 'B', false],
      ['c', 'C', false],
    ]);
  });

  it('[TC-C06b] 完了扱いを自分で変えた行は入力を残す。変えていなければ最新', () => {
    const out = rebaseDraft(
      OLD,
      [row('a', 'A', true), row('b', 'B'), row('c', 'C', true)],
      [item('a', 'A', false), item('b', 'B', true), item('c', 'C', true)],
    );
    expect(out.map((r) => r.isDone)).toEqual([true, true, true]);
  });

  it('[TC-C06c] 並べ替えた場合は自分の順。他人が削除した行は外れ、他人が追加した行・新規行は末尾（他人→自分の順）', () => {
    const draft = [row('c', 'C', true), row('a', 'A'), row('b', 'B'), row(null, '新規')];
    const latest = [item('a', 'A'), item('c', 'C', true), item('d', '他人D')];
    const out = rebaseDraft(OLD, draft, latest);
    expect(out.map((r) => r.name)).toEqual(['C', 'A', '他人D', '新規']);
  });

  it('[TC-C06d] 並べ替えていなければ最新の順。自分が削除した行は戻さない', () => {
    const draft = [row('a', 'A'), row('c', 'C', true)];
    const latest = [item('c', 'C', true), item('b', 'B'), item('a', 'A')];
    const out = rebaseDraft(OLD, draft, latest);
    expect(out.map((r) => r.id)).toEqual(['c', 'a']);
  });

  it('[TC-C06e] 古い基準に無い行（呼び出しの不整合）でも落ちず、最新の値で出す', () => {
    const out = rebaseDraft([], [row('x', 'X')], [item('x', '最新X')]);
    expect(out.map((r) => r.name)).toEqual(['最新X']);
  });
});

describe('deletedButChanged：境界', () => {
  const OLD = [item('a', 'A', false, 1), item('b', 'B', false, 1)];

  it('[TC-C06f] 削除した行を他人が変えていれば返す（名前・完了扱い・版番号のどれでも）', () => {
    expect(
      deletedButChanged(OLD, [], [item('a', '変更A', false, 1), item('b', 'B', false, 1)]).map(
        (i) => i.id,
      ),
    ).toEqual(['a']);
    expect(
      deletedButChanged(OLD, [], [item('a', 'A', true, 1), item('b', 'B', false, 1)]).map(
        (i) => i.id,
      ),
    ).toEqual(['a']);
    expect(
      deletedButChanged(OLD, [], [item('a', 'A', false, 2), item('b', 'B', false, 1)]).map(
        (i) => i.id,
      ),
    ).toEqual(['a']);
  });

  it('[TC-C06g] 変更なし・版番号が片方だけ未指定・他人も削除済み・下書きに残っている行は返さない', () => {
    expect(
      deletedButChanged(OLD, [], [item('a', 'A', false, 1), item('b', 'B', false, 1)]),
    ).toEqual([]);
    expect(
      deletedButChanged(OLD, [], [item('a', 'A', undefined, undefined), item('b', 'B', false, 1)]),
    ).toEqual([]);
    expect(deletedButChanged(OLD, [], [])).toEqual([]);
    expect(deletedButChanged(OLD, [row('a', 'A')], [item('a', '変更A', false, 2)])).toEqual([]);
  });
});
