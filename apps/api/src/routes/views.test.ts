import { describe, expect, it } from 'vitest';
import { averagePercent } from './views.js';

describe('averagePercent（ダッシュボードの進捗率。整数の四捨五入）', () => {
  it('0件は null（画面で「—」。REQ-042）', () => {
    expect(averagePercent(0, 0)).toBeNull();
  });

  it('割り切れる・端数を四捨五入する（.5 は切り上げ）', () => {
    expect(averagePercent(80, 2)).toBe(40);
    expect(averagePercent(100, 3)).toBe(33); // 33.33…
    expect(averagePercent(200, 3)).toBe(67); // 66.67
    expect(averagePercent(1, 2)).toBe(1); // 0.5 → 1
    expect(averagePercent(3, 2)).toBe(2); // 1.5 → 2
    expect(averagePercent(0, 5)).toBe(0);
    expect(averagePercent(500, 5)).toBe(100);
  });
});
