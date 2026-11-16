/**
 * お知らせ（5.2・7.16）の日時の扱い。すべて日本時間（JST、UTC+9。夏時間なし）。
 * 画面の入力（datetime-local）は「2026-11-20T22:00」の形の日本時間の壁時計。API は +09:00 つきの ISO で送る。
 */
const JST_OFFSET_MIN = 9 * 60;

const PARTS = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'numeric',
  day: 'numeric',
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: false,
});

function parts(iso: string): Record<string, string> {
  return Object.fromEntries(PARTS.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
}

/** `11/20（金）22:00`。時は 0 詰めしない（設計 5.2 の例の「6:00」）。 */
export function formatMaintenancePoint(iso: string): string {
  const p = parts(iso);
  const hour = p['hour'] === '24' ? '0' : String(Number(p['hour']));
  return `${p['month']}/${p['day']}（${p['weekday']}）${hour}:${p['minute']}`;
}

/**
 * 保守中の画面（SCR-E。7.17）の「終了予定」。今日の日付と同じ日なら「6:00」、別の日なら「11/21（土）6:00」（日本時間）。
 */
export function formatMaintenanceEnd(endIso: string, now: number = Date.now()): string {
  const day = (ms: number) => formatMonthDay(new Date(ms).toISOString());
  return day(new Date(endIso).getTime()) === day(now)
    ? formatMaintenancePoint(endIso).replace(/^[^（]*（[^）]*）/, '')
    : formatMaintenancePoint(endIso);
}

/**
 * 今の保守の終了予定時刻を、お知らせ（停止予定つき）から選ぶ。停止予定の範囲に今が入っているもの、なければ
 * これから始まるもの（開始が近い順）は選ばない（保守中でないのに終了時刻を示さない）。なければ null。
 */
export function currentMaintenanceEnd(
  notices: readonly { maintenanceStart: string | null; maintenanceEnd: string | null }[],
  now: number = Date.now(),
): string | null {
  const ends = notices
    .filter((n) => n.maintenanceStart && n.maintenanceEnd)
    .filter(
      (n) =>
        new Date(n.maintenanceStart as string).getTime() <= now &&
        now < new Date(n.maintenanceEnd as string).getTime(),
    )
    .map((n) => n.maintenanceEnd as string)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime());
  return ends[0] ?? null;
}

/** 「11/20（金）22:00〜11/21（土）6:00」 */
export function formatMaintenanceRange(startIso: string, endIso: string): string {
  return `${formatMaintenancePoint(startIso)}〜${formatMaintenancePoint(endIso)}`;
}

/** `11/20`（表示期間の短い表記。日本時間） */
export function formatMonthDay(iso: string): string {
  const p = parts(iso);
  return `${p['month']}/${p['day']}`;
}

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** 入力欄の値（日本時間の壁時計）を、+09:00 つきの ISO にする。形が違えば null。 */
export function localToIso(local: string): string | null {
  if (!LOCAL_PATTERN.test(local)) return null;
  const date = new Date(`${local}:00+09:00`);
  return Number.isNaN(date.getTime()) ? null : `${local}:00+09:00`;
}

/** ISO を、入力欄の値（日本時間の壁時計 `yyyy-mm-ddThh:mm`）にする。 */
export function isoToLocal(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + JST_OFFSET_MIN * 60_000);
  return shifted.toISOString().slice(0, 16);
}

/** 入力欄の値の大小の比較に使う（日本時間の壁時計をそのままミリ秒にする）。 */
function wallMs(local: string): number {
  return Date.parse(`${local}:00Z`);
}

export function isLocalBefore(a: string, b: string): boolean {
  return wallMs(a) < wallMs(b);
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/**
 * 停止予定の警告（7.16。登録は止めない）。
 * - short：停止予定の開始が登録時点（now）から3日未満
 * - outside：停止予定が保守時間帯（22:00〜翌6:00）の外
 */
export function maintenanceWarnings(
  startLocal: string,
  endLocal: string,
  now: number = Date.now(),
): { short: boolean; outside: boolean } {
  const start = wallMs(startLocal);
  const end = wallMs(endLocal);
  const nowWall = now + JST_OFFSET_MIN * MIN;
  const short = start < nowWall + 3 * DAY;

  const dayStart = Math.floor(start / DAY) * DAY;
  const minutes = (start - dayStart) / MIN;
  // 開始を含む夜の時間帯（当日の 22:00 から翌 6:00、または前日の 22:00 から当日 6:00）
  let windowStart: number | null = null;
  if (minutes >= 22 * 60) windowStart = dayStart + 22 * 60 * MIN;
  else if (minutes < 6 * 60) windowStart = dayStart - 2 * 60 * MIN;
  const outside = windowStart === null || end > windowStart + 8 * 60 * MIN;
  return { short, outside };
}

export type NoticeStatus = 'scheduled' | 'active' | 'ended';

/** 表示前＝予約、表示期間内＝表示中、過ぎた＝終了 */
export function noticeStatus(
  n: { displayFrom: string; displayUntil: string },
  now: number = Date.now(),
): NoticeStatus {
  if (now < new Date(n.displayFrom).getTime()) return 'scheduled';
  if (now >= new Date(n.displayUntil).getTime()) return 'ended';
  return 'active';
}
