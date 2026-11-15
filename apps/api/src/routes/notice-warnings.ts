/**
 * お知らせの停止予定の警告（API 4.7 #55・#56。NFR-023）。保存は止めない（警告を返すだけ）。
 *  - MAINTENANCE_SHORT_NOTICE：停止予定の開始が、登録（更新）の時点から3日未満。
 *  - MAINTENANCE_OUTSIDE_WINDOW：停止予定が保守時間帯（日本時間 22:00〜翌6:00）に収まらない。
 * 時刻は UTC の一点（Date）で受け、日本時間（UTC+9。夏時間なし）に直して判定する。
 */
import { MAINTENANCE_NOTICE, type NoticeWarning } from '@app/shared';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const JST_OFFSET_MS = 9 * HOUR_MS;

/** 停止予定の開始・終了が、1つの保守時間帯（その日の22:00〜翌6:00）に収まるか。 */
export function isWithinMaintenanceWindow(start: Date, end: Date): boolean {
  const s = start.getTime() + JST_OFFSET_MS;
  const e = end.getTime() + JST_OFFSET_MS;
  const windowOpen = MAINTENANCE_NOTICE.windowStartHour * HOUR_MS;
  const windowLength =
    (24 - MAINTENANCE_NOTICE.windowStartHour + MAINTENANCE_NOTICE.windowEndHour) * HOUR_MS;
  // 開始を含む（または直前に始まった）22:00 を窓の始まりにする。
  const open = Math.floor((s - windowOpen) / DAY_MS) * DAY_MS + windowOpen;
  return s >= open && s < open + windowLength && e <= open + windowLength;
}

export function maintenanceWarnings(
  now: Date,
  maintenanceStart: Date | null,
  maintenanceEnd: Date | null,
): NoticeWarning[] {
  if (maintenanceStart === null || maintenanceEnd === null) return [];
  const warnings: NoticeWarning[] = [];
  if (maintenanceStart.getTime() < now.getTime() + MAINTENANCE_NOTICE.minDaysAhead * DAY_MS) {
    warnings.push({
      code: 'MAINTENANCE_SHORT_NOTICE',
      message: '停止予定の開始まで3日未満です。計画停止は3日前までに利用者へ知らせる決まりです。',
    });
  }
  if (!isWithinMaintenanceWindow(maintenanceStart, maintenanceEnd)) {
    warnings.push({
      code: 'MAINTENANCE_OUTSIDE_WINDOW',
      message: '停止予定が保守時間帯（22:00〜翌6:00）の外にあります。',
    });
  }
  return warnings;
}
