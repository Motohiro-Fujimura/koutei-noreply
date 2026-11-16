const JST = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** `2026/11/17 10:32`（日本時間） */
export function formatDateTime(iso: string): string {
  const parts = Object.fromEntries(JST.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  const hour = parts['hour'] === '24' ? '00' : parts['hour'];
  return `${parts['year']}/${parts['month']}/${parts['day']} ${hour}:${parts['minute']}`;
}

/** 期限までの残り時間（時間単位に切り上げ。過ぎていれば 0 以下） */
export function hoursUntil(iso: string, now: number = Date.now()): number {
  return Math.ceil((new Date(iso).getTime() - now) / 3_600_000);
}

const JST_SECONDS = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** `2026/11/17 10:32:08`（日本時間・秒まで。変更履歴） */
export function formatDateTimeSeconds(iso: string): string {
  const p = Object.fromEntries(
    JST_SECONDS.formatToParts(new Date(iso)).map((x) => [x.type, x.value]),
  );
  const hour = p['hour'] === '24' ? '00' : p['hour'];
  return `${p['year']}/${p['month']}/${p['day']} ${hour}:${p['minute']}:${p['second']}`;
}
