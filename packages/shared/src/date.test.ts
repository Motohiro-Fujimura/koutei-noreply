import { describe, expect, it } from 'vitest';
import {
  fromDateOnly,
  isInDateRange,
  isRealDate,
  toDateOnly,
  toJstIso,
  todayInJst,
} from './date.js';

describe('日付の変換（DES-036）', () => {
  it('往復で値が変わらない', () => {
    for (const s of ['2000-01-01', '2024-02-29', '2099-12-31']) {
      expect(toDateOnly(fromDateOnly(s))).toBe(s);
    }
  });
  it('fromDateOnly は UTC 0時を返す', () => {
    expect(fromDateOnly('2026-09-15').toISOString()).toBe('2026-09-15T00:00:00.000Z');
  });
  it('実在しない日付は例外', () => {
    expect(() => fromDateOnly('2023-02-29')).toThrow(RangeError);
    expect(isRealDate('2026-04-31')).toBe(false);
    expect(isRealDate('2026-4-1')).toBe(false);
  });
  it('範囲の判定（境界）', () => {
    expect(isInDateRange('2000-01-01')).toBe(true);
    expect(isInDateRange('1999-12-31')).toBe(false);
    expect(isInDateRange('2099-12-31')).toBe(true);
    expect(isInDateRange('2100-01-01')).toBe(false);
  });
  it('「今日」は日本時間で求める（UTC の日付をまたぐ時刻）', () => {
    expect(todayInJst(new Date('2026-12-09T14:59:59Z'))).toBe('2026-12-09');
    expect(todayInJst(new Date('2026-12-09T15:00:00Z'))).toBe('2026-12-10');
  });
});

describe('toJstIso（日本時間のオフセット付き。API 2.1）', () => {
  it('UTC の時刻を +09:00 で出す。秒未満は切り捨てる', () => {
    expect(toJstIso(new Date('2026-09-15T00:00:00.000Z'))).toBe('2026-09-15T09:00:00+09:00');
    expect(toJstIso(new Date('2026-09-15T14:59:59.999Z'))).toBe('2026-09-15T23:59:59+09:00');
  });
  it('日付をまたぐ（UTC 15:00 は翌日 0 時）', () => {
    expect(toJstIso(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01-01T00:00:00+09:00');
  });
});
