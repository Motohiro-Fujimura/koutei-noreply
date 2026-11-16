import { describe, expect, it } from 'vitest';
import {
  filtersToQuery,
  parseDue,
  parseFilters,
  parseSort,
  rangeOrderError,
  sanitizeFilters,
  validProjectIds,
} from './filters';

describe('絞り込みの URL（設計 5.9）', () => {
  it('URL から読み、API のクエリにする（project・status は繰り返し）', () => {
    const f = parseFilters(
      new URLSearchParams(
        'project=p1,p2&me=1&plan=u3&status=s1,s2&due=soon&sort=plannedEndDate:desc',
      ),
    );
    expect(f.projects).toEqual(['p1', 'p2']);
    expect(f.mine).toBe(true);
    const q = filtersToQuery(f);
    expect(q['projectId']).toEqual(['p1', 'p2']);
    expect(q['statusId']).toEqual(['s1', 's2']);
    expect(q['mine']).toBe(true);
    expect(q['plannedAssigneeId']).toEqual(['u3']);
    expect(q['due']).toBe('soon');
    expect(q['sort']).toBe('plannedEndDate:desc');
  });
  it('かんばんは状態・並べ替えを送らない', () => {
    const f = parseFilters(new URLSearchParams('status=s1&sort=name:asc'));
    const q = filtersToQuery(f, { kanban: true });
    expect(q['statusId']).toBeUndefined();
    expect(q['sort']).toBeUndefined();
  });
  it('期間指定と順序の誤り', () => {
    expect(parseDue('range:2026-12-01..2026-12-31')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(parseDue('range:..2026-12-31')).toEqual({ from: '', to: '2026-12-31' });
    expect(parseDue('foo')).toBeNull();
    const f = parseFilters(new URLSearchParams('due=range:2026-12-31..2026-12-01'));
    expect(rangeOrderError(f.due)).toBe(true);
    expect(filtersToQuery(f)['plannedEndFrom']).toBeUndefined();
  });
  it('担当者は複数・「（未設定）」＝none', () => {
    const f = parseFilters(new URLSearchParams('plan=u1,none&actual=none'));
    expect(f.plan).toEqual(['u1', 'none']);
    expect(filtersToQuery(f)['actualAssigneeId']).toEqual(['none']);
  });
  it('不正な並べ替えは無視する', () => {
    expect(parseSort('name:up')).toBeNull();
    expect(parseSort('secret:asc')).toBeNull();
    expect(parseSort('name:desc')).toEqual({ key: 'name', dir: 'desc' });
  });
});

describe('API へ送る前の整形（RV3-002）', () => {
  const U = (n: number) => `5a000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const known = {
    projects: [
      { id: U(1), isArchived: false },
      { id: U(2), isArchived: true },
    ],
    statusIds: new Set([U(11), U(12)]),
  };
  const parse = (q: string) => parseFilters(new URLSearchParams(q));

  it('参照できないプロジェクトを落とす（アーカイブ中は「含む」か選択済みのときだけ。ProjectPicker と同じ関数）', () => {
    expect(validProjectIds([U(1), U(9)], known.projects, false)).toEqual([U(1)]);
    expect(validProjectIds([U(2)], known.projects, false)).toEqual([U(2)]);
    expect(validProjectIds([], known.projects, true)).toEqual([]);
    const f = sanitizeFilters(parse(`project=${U(1)},${U(9)},zzz`), known);
    expect(f.projects).toEqual([U(1)]);
  });
  it('UUID の形でない値を落とす。担当者は none を残す。状態は今ある状態との積', () => {
    const f = sanitizeFilters(
      parse(`plan=zzz,none,${U(5)}&actual=1%3B%20DROP&status=${U(11)},${U(99)},abc`),
      known,
    );
    expect(f.plan).toEqual(['none', U(5)]);
    expect(f.actual).toEqual([]);
    expect(f.status).toEqual([U(11)]);
  });
  it('件数を API の上限（プロジェクト・担当者 50、状態 10）で切り、重複を除く', () => {
    const many = Array.from({ length: 70 }, (_, i) => U(100 + i));
    const status = Array.from({ length: 15 }, (_, i) => U(200 + i));
    const f = sanitizeFilters(
      parse(
        `project=${many.join(',')}&plan=${many.join(',')},${many[0]}&status=${status.join(',')}`,
      ),
      {
        projects: many.map((id) => ({ id, isArchived: false })),
        statusIds: new Set(status),
      },
    );
    expect(f.projects).toHaveLength(50);
    expect(f.plan).toHaveLength(50);
    expect(f.status).toHaveLength(10);
  });
});
