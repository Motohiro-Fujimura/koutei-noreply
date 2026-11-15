import { describe, expect, it } from 'vitest';
import { formatPeriod } from './format';

describe('formatPeriod', () => {
  it('同じ年は終了日の年を省く', () => {
    expect(formatPeriod('2026-04-01', '2026-12-28')).toBe('2026/04/01〜12/28');
  });
  it('年が違えば両方に年を付ける', () => {
    expect(formatPeriod('2026-11-01', '2027-03-31')).toBe('2026/11/01〜2027/03/31');
  });
  it('片方だけ・なし', () => {
    expect(formatPeriod('2026-04-01', null)).toBe('2026/04/01〜');
    expect(formatPeriod(null, '2026-12-28')).toBe('〜2026/12/28');
    expect(formatPeriod(null, null)).toBeNull();
  });
});
