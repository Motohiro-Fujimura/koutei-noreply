import { describe, expect, it } from 'vitest';
import {
  formatMaintenanceRange,
  isoToLocal,
  isLocalBefore,
  localToIso,
  maintenanceWarnings,
  noticeStatus,
  formatMaintenanceEnd,
  currentMaintenanceEnd,
} from './noticeTime';

describe('お知らせの日時（日本時間）', () => {
  it('停止予定の表記：「11/20（金）22:00〜11/21（土）6:00」（時は0詰めしない）', () => {
    expect(formatMaintenanceRange('2026-11-20T22:00:00+09:00', '2026-11-21T06:00:00+09:00')).toBe(
      '11/20（金）22:00〜11/21（土）6:00',
    );
  });

  it('UTC の時刻も日本時間で表す', () => {
    expect(formatMaintenanceRange('2026-11-20T13:00:00Z', '2026-11-20T21:00:00Z')).toBe(
      '11/20（金）22:00〜11/21（土）6:00',
    );
  });

  it('入力欄の値と ISO の相互変換（+09:00）', () => {
    expect(localToIso('2026-11-20T22:00')).toBe('2026-11-20T22:00:00+09:00');
    expect(isoToLocal('2026-11-20T22:00:00+09:00')).toBe('2026-11-20T22:00');
    expect(isoToLocal('2026-11-20T13:00:00Z')).toBe('2026-11-20T22:00');
    expect(localToIso('')).toBeNull();
    expect(localToIso('2026-11-20')).toBeNull();
    expect(localToIso('2026-13-40T99:00')).toBeNull();
  });

  it('日時の前後の比較', () => {
    expect(isLocalBefore('2026-11-20T22:00', '2026-11-20T22:01')).toBe(true);
    expect(isLocalBefore('2026-11-20T22:00', '2026-11-20T22:00')).toBe(false);
  });

  describe('停止予定の警告', () => {
    const now = Date.parse('2026-11-15T10:00:00+09:00');

    it('3日以上先で、22:00〜翌6:00 の中なら警告なし', () => {
      expect(maintenanceWarnings('2026-11-20T22:00', '2026-11-21T06:00', now)).toEqual({
        short: false,
        outside: false,
      });
    });

    it('開始が登録から3日未満なら short（ちょうど3日後は含まない）', () => {
      expect(maintenanceWarnings('2026-11-17T22:00', '2026-11-18T02:00', now).short).toBe(true);
      expect(maintenanceWarnings('2026-11-18T10:00', '2026-11-18T11:00', now).short).toBe(false);
    });

    it('時間帯の外：開始が21:00・終了が翌6:01・日中は outside', () => {
      expect(maintenanceWarnings('2026-11-20T21:00', '2026-11-21T02:00', now).outside).toBe(true);
      expect(maintenanceWarnings('2026-11-20T22:00', '2026-11-21T06:01', now).outside).toBe(true);
      expect(maintenanceWarnings('2026-11-20T12:00', '2026-11-20T13:00', now).outside).toBe(true);
    });

    it('時間帯の中：日付をまたぐ・深夜に始まる', () => {
      expect(maintenanceWarnings('2026-11-20T23:30', '2026-11-21T05:59', now).outside).toBe(false);
      expect(maintenanceWarnings('2026-11-21T02:00', '2026-11-21T05:00', now).outside).toBe(false);
    });
  });

  it('状態：予約・表示中・終了', () => {
    const n = {
      displayFrom: '2026-11-14T00:00:00+09:00',
      displayUntil: '2026-11-21T00:00:00+09:00',
    };
    expect(noticeStatus(n, Date.parse('2026-11-13T12:00:00+09:00'))).toBe('scheduled');
    expect(noticeStatus(n, Date.parse('2026-11-15T12:00:00+09:00'))).toBe('active');
    expect(noticeStatus(n, Date.parse('2026-11-21T00:00:00+09:00'))).toBe('ended');
  });
});

describe('保守中の終了予定（SCR-E。設計 7.17）', () => {
  const n = (start: string, end: string) => ({ maintenanceStart: start, maintenanceEnd: end });
  const at = (iso: string) => Date.parse(iso);

  it('終了が今日なら時刻だけ（0 詰めしない）、別の日なら日付つき', () => {
    const end = '2026-11-21T06:00:00+09:00';
    expect(formatMaintenanceEnd(end, at('2026-11-21T01:00:00+09:00'))).toBe('6:00');
    expect(formatMaintenanceEnd(end, at('2026-11-20T23:00:00+09:00'))).toBe('11/21（土）6:00');
  });

  it('停止予定の範囲に今が入っているお知らせの終了を選ぶ（複数なら遅いほう）', () => {
    const list = [
      n('2026-11-20T22:00:00+09:00', '2026-11-21T06:00:00+09:00'),
      n('2026-11-20T22:00:00+09:00', '2026-11-21T08:00:00+09:00'),
    ];
    expect(currentMaintenanceEnd(list, at('2026-11-21T01:00:00+09:00'))).toBe(
      '2026-11-21T08:00:00+09:00',
    );
  });

  it('範囲の前・後、停止予定のないお知らせは選ばない', () => {
    const list = [n('2026-11-20T22:00:00+09:00', '2026-11-21T06:00:00+09:00')];
    expect(currentMaintenanceEnd(list, at('2026-11-20T12:00:00+09:00'))).toBeNull();
    expect(currentMaintenanceEnd(list, at('2026-11-21T06:00:00+09:00'))).toBeNull();
    expect(
      currentMaintenanceEnd(
        [{ maintenanceStart: null, maintenanceEnd: null }],
        at('2026-11-21T01:00:00+09:00'),
      ),
    ).toBeNull();
  });
});
