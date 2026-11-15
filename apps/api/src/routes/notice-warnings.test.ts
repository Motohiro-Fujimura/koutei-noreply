import { describe, expect, it } from 'vitest';
import { isWithinMaintenanceWindow, maintenanceWarnings } from './notice-warnings.js';

/** 日本時間の日時から Date を作る。 */
const jst = (s: string): Date => new Date(`${s}:00+09:00`);

describe('isWithinMaintenanceWindow（日本時間 22:00〜翌6:00）', () => {
  it('窓の中に収まる', () => {
    expect(isWithinMaintenanceWindow(jst('2026-11-20T22:00'), jst('2026-11-21T06:00'))).toBe(true); // 端を含む
    expect(isWithinMaintenanceWindow(jst('2026-11-20T23:00'), jst('2026-11-21T02:00'))).toBe(true);
    expect(isWithinMaintenanceWindow(jst('2026-11-21T01:00'), jst('2026-11-21T05:59'))).toBe(true); // 日付をまたいだ後
    expect(isWithinMaintenanceWindow(jst('2026-11-20T22:00'), jst('2026-11-20T23:00'))).toBe(true); // 同じ日の中
  });

  it('開始が窓より前・終了が窓より後は外', () => {
    expect(isWithinMaintenanceWindow(jst('2026-11-20T21:59'), jst('2026-11-20T23:00'))).toBe(false);
    expect(isWithinMaintenanceWindow(jst('2026-11-20T23:00'), jst('2026-11-21T06:01'))).toBe(false);
    expect(isWithinMaintenanceWindow(jst('2026-11-21T06:00'), jst('2026-11-21T07:00'))).toBe(false); // 開始が窓の終わり
  });

  it('昼間・日をまたいで次の窓に届く長い停止は外', () => {
    expect(isWithinMaintenanceWindow(jst('2026-11-20T10:00'), jst('2026-11-20T11:00'))).toBe(false);
    expect(isWithinMaintenanceWindow(jst('2026-11-20T23:00'), jst('2026-11-21T23:00'))).toBe(false);
  });

  it('UTC 表記でも日本時間で判定する（13:00Z＝22:00 JST）', () => {
    expect(
      isWithinMaintenanceWindow(new Date('2026-11-20T13:00:00Z'), new Date('2026-11-20T20:00:00Z')),
    ).toBe(true);
    expect(
      isWithinMaintenanceWindow(new Date('2026-11-20T12:59:00Z'), new Date('2026-11-20T20:00:00Z')),
    ).toBe(false);
  });
});

describe('maintenanceWarnings', () => {
  const now = jst('2026-11-14T10:00');

  it('停止予定がなければ警告なし', () => {
    expect(maintenanceWarnings(now, null, null)).toEqual([]);
  });

  it('3日以上先で保守時間帯の中なら警告なし（ちょうど3日は警告なし）', () => {
    expect(maintenanceWarnings(now, jst('2026-11-20T22:00'), jst('2026-11-21T02:00'))).toEqual([]);
    expect(
      maintenanceWarnings(
        jst('2026-11-17T22:00'),
        jst('2026-11-20T22:00'),
        jst('2026-11-21T02:00'),
      ),
    ).toEqual([]);
  });

  it('開始まで3日未満は MAINTENANCE_SHORT_NOTICE（境界：3日より1分短い）', () => {
    const w = maintenanceWarnings(
      jst('2026-11-17T22:01'),
      jst('2026-11-20T22:00'),
      jst('2026-11-21T02:00'),
    );
    expect(w.map((x) => x.code)).toEqual(['MAINTENANCE_SHORT_NOTICE']);
    expect(w[0]?.message).toContain('3日未満');
  });

  it('保守時間帯の外は MAINTENANCE_OUTSIDE_WINDOW。両方に当たれば2件', () => {
    expect(
      maintenanceWarnings(now, jst('2026-11-20T10:00'), jst('2026-11-20T12:00')).map((x) => x.code),
    ).toEqual(['MAINTENANCE_OUTSIDE_WINDOW']);
    expect(
      maintenanceWarnings(now, jst('2026-11-15T10:00'), jst('2026-11-15T12:00')).map((x) => x.code),
    ).toEqual(['MAINTENANCE_SHORT_NOTICE', 'MAINTENANCE_OUTSIDE_WINDOW']);
  });
});
