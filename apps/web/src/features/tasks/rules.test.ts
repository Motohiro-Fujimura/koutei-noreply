import { describe, expect, it } from 'vitest';
import {
  describeVariance,
  dueInfo,
  formatDate,
  formatShortDate,
  toHalfWidth,
  varianceOf,
} from './rules';

describe('dueInfo（設計 5.6）', () => {
  const today = '2026-11-14';
  it('予定終了日が当日より前なら期限切れ（超過日数）', () => {
    expect(dueInfo('2026-11-09', today, 3, false)).toEqual({ kind: 'overdue', days: 5 });
  });
  it('当日〜当日＋N日は期限間近（本日は0日）', () => {
    expect(dueInfo('2026-11-14', today, 3, false)).toEqual({ kind: 'soon', days: 0 });
    expect(dueInfo('2026-11-17', today, 3, false)).toEqual({ kind: 'soon', days: 3 });
    expect(dueInfo('2026-11-18', today, 3, false)).toBeNull();
  });
  it('完了扱い・予定終了日が空ならどの強調も出さない（REQ-040）', () => {
    expect(dueInfo('2026-11-01', today, 3, true)).toBeNull();
    expect(dueInfo(null, today, 3, false)).toBeNull();
  });
  it('月をまたぐ日数も数える', () => {
    expect(dueInfo('2026-12-01', '2026-11-29', 3, false)).toEqual({ kind: 'soon', days: 2 });
  });
});

describe('予実差異（設計 5.6）', () => {
  it('実−予定。どちらかが空なら null', () => {
    expect(varianceOf('8.00', '3.50')).toBe('-4.50');
    expect(varianceOf('1', '2.5')).toBe('1.50');
    expect(varianceOf('2', '2')).toBe('0.00');
    expect(varianceOf('8', null)).toBeNull();
    expect(varianceOf(null, '1')).toBeNull();
    expect(varianceOf('abc', '1')).toBeNull();
  });
  it('全角の数字も半角にして計算する', () => {
    expect(varianceOf('１．５', '３')).toBe('1.50');
  });
  it('表示：正は▲、負は▼、0 と空', () => {
    expect(describeVariance('1.50')).toEqual({ text: '+1.50h ▲', tone: 'over' });
    expect(describeVariance('-2.50')).toEqual({ text: '-2.50h ▼', tone: 'short' });
    expect(describeVariance('0.00')).toEqual({ text: '0.00h', tone: 'zero' });
    expect(describeVariance(null)).toEqual({ text: '—', tone: 'none' });
  });
});

describe('書式', () => {
  it('日付・半角化', () => {
    expect(formatDate('2026-12-05')).toBe('2026/12/05');
    expect(formatDate(null)).toBe('—');
    expect(toHalfWidth(' １２．５０ ')).toBe('12.50');
  });
  it('カードの日付は年が違うときだけ年を付ける', () => {
    expect(formatShortDate('2026-12-05', '2026-11-14')).toBe('12/5');
    expect(formatShortDate('2027-01-05', '2026-11-14')).toBe('2027/1/5');
    expect(formatShortDate(null, '2026-11-14')).toBe('—');
  });
});
