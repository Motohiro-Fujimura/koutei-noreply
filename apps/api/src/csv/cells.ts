/**
 * 取り込みの数値・日付・日時のセルの変換（API 5.3 の列ごとの変換。DES-066）。
 * 入力は前後の空白を除いたセルの文字列。全角数字は NFKC で半角にそろえてから判定する。
 * 工数は浮動小数点に変換しない（10進の文字列のまま検査・正規化する）。
 * 結果は `{ ok: true, value }` か `{ ok: false, code }`（code は API 5.4 の行ごとのエラーコード）。
 */
import { DATE_MAX, DATE_MIN, isRealDate, type CsvRowErrorCode } from '@app/shared';

export type CellResult<T> = { ok: true; value: T } | { ok: false; code: CsvRowErrorCode };

const fail = (code: CsvRowErrorCode): { ok: false; code: CsvRowErrorCode } => ({ ok: false, code });

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Excel の 1900 年方式のシリアル値の起点（1899-12-30。1900-02-29 の誤りを織り込んだ値）。 */
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
/** これ未満は 1900-02-29 の問題で日付が一意に決まらないため範囲外とする（設計 5.3）。 */
const EXCEL_SERIAL_MIN = 61;

function ymd(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

/** `yyyy-mm-dd` が暦に実在し、2000〜2099 年の範囲か。 */
function checkRealDateInRange(y: number, m: number, d: number): CellResult<string> {
  const text = ymd(y, m, d);
  if (!isRealDate(text)) return fail('DATE_INVALID');
  if (text < DATE_MIN || text > DATE_MAX) return fail('DATE_OUT_OF_RANGE');
  return { ok: true, value: text };
}

/** Excel のシリアル値の整数部 → `yyyy-mm-dd`。範囲外は DATE_OUT_OF_RANGE。 */
function dateFromSerialDays(days: number): CellResult<string> {
  if (!Number.isSafeInteger(days) || days < EXCEL_SERIAL_MIN) return fail('DATE_OUT_OF_RANGE');
  // 2099-12-31 のシリアル値は 73,050 程度。桁あふれの前に範囲外とする。
  if (days > 200_000) return fail('DATE_OUT_OF_RANGE');
  const d = new Date(EXCEL_EPOCH_MS + days * 86_400_000);
  return checkRealDateInRange(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

const DATE_YMD = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/;
const DATE_MD = /^(\d{1,2})[/-](\d{1,2})$/;
const SERIAL = /^(\d{1,9})(?:\.(\d+))?$/;

/** 日付（予定納期・予定開始日）→ `yyyy-mm-dd`。 */
export function parseDateCell(raw: string): CellResult<string> {
  const s = raw.normalize('NFKC').trim();
  const ymdMatch = DATE_YMD.exec(s);
  if (ymdMatch)
    return checkRealDateInRange(+(ymdMatch[1] ?? 0), +(ymdMatch[2] ?? 0), +(ymdMatch[3] ?? 0));
  if (DATE_MD.test(s)) return fail('DATE_NO_YEAR');
  const serial = SERIAL.exec(s);
  if (serial) return dateFromSerialDays(Number(serial[1])); // 小数部は無視する
  return fail('DATE_INVALID');
}

const DATETIME_YMD =
  /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:(?:\s+|T)(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const DATETIME_MD = /^(\d{1,2})[/-](\d{1,2})(?:(?:\s+|T)\d{1,2}:\d{2}(?::\d{2})?)?$/;

/** 日時（開始日時・終了日時。日本時間）→ ISO 8601（`yyyy-mm-ddThh:mm:00+09:00`）。 */
export function parseDateTimeCell(raw: string): CellResult<string> {
  const s = raw.normalize('NFKC').trim();
  const m = DATETIME_YMD.exec(s);
  if (m) {
    const date = checkRealDateInRange(+(m[1] ?? 0), +(m[2] ?? 0), +(m[3] ?? 0));
    if (!date.ok) return date;
    const hh = m[4] === undefined ? 0 : Number(m[4]);
    const mm = m[5] === undefined ? 0 : Number(m[5]);
    // 秒は付いていてもよいが 00 だけ（分未満は受け付けない）。
    if (hh > 23 || mm > 59 || (m[6] !== undefined && Number(m[6]) !== 0)) {
      return fail('DATETIME_INVALID');
    }
    return { ok: true, value: `${date.value}T${pad2(hh)}:${pad2(mm)}:00+09:00` };
  }
  if (DATETIME_MD.test(s)) return fail('DATE_NO_YEAR');
  const serial = SERIAL.exec(s);
  if (serial) {
    const date = dateFromSerialDays(Number(serial[1]));
    if (!date.ok) return date;
    // 小数部＝1 日の中の時刻。最も近い分に丸める（浮動小数点の誤差〔…59.99 秒〕の吸収。データ編 J-7）。
    const minutes = Math.round(Number(`0.${serial[2] ?? '0'}`) * 1_440);
    if (minutes >= 1_440) {
      // 23:59:30 以降は丸めると翌日の 0:00 になる。
      const next = new Date(Date.parse(`${date.value}T00:00:00Z`) + 86_400_000);
      const nd = checkRealDateInRange(
        next.getUTCFullYear(),
        next.getUTCMonth() + 1,
        next.getUTCDate(),
      );
      return nd.ok ? { ok: true, value: `${nd.value}T00:00:00+09:00` } : nd;
    }
    return {
      ok: true,
      value: `${date.value}T${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}:00+09:00`,
    };
  }
  return fail('DATETIME_INVALID');
}

const HOURS = /^(-)?(\d+)(?:\.(\d+))?$/;

/**
 * 工数 → 小数 2 桁の 10 進文字列（`8.00`）。空は呼び出し側が扱う。
 * 数値でない → HOURS_INVALID、負・999.99 超 → HOURS_RANGE、小数第 3 位以下に 0 以外がある → HOURS_SCALE
 * （1.500 のように余分な 0 だけなら値は変わらないので受ける。丸めはしない）。
 */
export function parseHoursCell(raw: string): CellResult<string> {
  const s = raw.normalize('NFKC').trim();
  const m = HOURS.exec(s);
  if (!m) return fail('HOURS_INVALID');
  const intPart = (m[2] ?? '0').replace(/^0+(?=\d)/, '');
  const frac = m[3] ?? '';
  // 負の値は範囲外（-0 も含めて受けない）。
  if (m[1] !== undefined) return fail('HOURS_RANGE');
  // 小数第 3 位以下に 0 以外があれば拒否（丸めない）。範囲より先に判定する（直し方が違うため）。
  if (/[^0]/.test(frac.slice(2))) return fail('HOURS_SCALE');
  // 小数 2 桁までなら、整数部が 999 以下であることが 999.99 以下であることと同じ。
  if (intPart.length > 3 || Number(intPart) > 999) return fail('HOURS_RANGE');
  return { ok: true, value: `${Number(intPart)}.${frac.slice(0, 2).padEnd(2, '0')}` };
}

/** 進捗率 → 0〜100 の整数。 */
export function parseProgressCell(raw: string): CellResult<number> {
  const s = raw.normalize('NFKC').trim();
  if (!/^\d{1,3}$/.test(s)) return fail('PROGRESS_INVALID');
  const n = Number(s);
  return n > 100 ? fail('PROGRESS_INVALID') : { ok: true, value: n };
}
