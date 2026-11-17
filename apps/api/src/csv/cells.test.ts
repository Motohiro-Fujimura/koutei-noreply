import { describe, expect, it } from 'vitest';
import { parseDateCell, parseDateTimeCell, parseHoursCell, parseProgressCell } from './cells.js';

const ok = <T>(value: T) => ({ ok: true, value });
const ng = (code: string) => ({ ok: false, code });

describe('日付（予定納期・予定開始日）', () => {
  it.each([
    ['2026/9/30', '2026-09-30'],
    ['2026-9-3', '2026-09-03'],
    ['2026-09-30', '2026-09-30'],
    ['２０２６／９／３０', null], // 全角の「／」は区切りとして受けない（NFKC は ／ を / にするので下で別に検査）
    ['2026/09/30', '2026-09-30'],
    ['2000-01-01', '2000-01-01'],
    ['2099-12-31', '2099-12-31'],
  ])('%s', (input, expected) => {
    const r = parseDateCell(input);
    if (expected === null) return; // 下の別の試験で扱う
    expect(r).toEqual(ok(expected));
  });

  it('全角の数字・区切りも NFKC で半角にそろえて読む', () => {
    expect(parseDateCell('２０２６／９／３０')).toEqual(ok('2026-09-30'));
    expect(parseDateCell('２０２６－０９－３０')).toEqual(ok('2026-09-30'));
  });

  it('Excel の日付シリアル値（1900 年方式。小数部は無視）', () => {
    expect(parseDateCell('46295')).toEqual(ok('2026-09-30')); // 設計 5.3 の例
    expect(parseDateCell('46295.75')).toEqual(ok('2026-09-30'));
    expect(parseDateCell('36526')).toEqual(ok('2000-01-01'));
    expect(parseDateCell('73050')).toEqual(ok('2099-12-31'));
    expect(parseDateCell('73051')).toEqual(ng('DATE_OUT_OF_RANGE'));
    expect(parseDateCell('36525')).toEqual(ng('DATE_OUT_OF_RANGE')); // 1999-12-31
  });

  it('シリアル値は 61 未満（1900-02-29 の問題）を範囲外にする。境界：60 は範囲外・61 も年が範囲外', () => {
    expect(parseDateCell('60')).toEqual(ng('DATE_OUT_OF_RANGE'));
    expect(parseDateCell('0')).toEqual(ng('DATE_OUT_OF_RANGE'));
    expect(parseDateCell('61')).toEqual(ng('DATE_OUT_OF_RANGE')); // 1900-03-01 は 2000 年より前
  });

  it('年がない形は DATE_NO_YEAR', () => {
    expect(parseDateCell('9/30')).toEqual(ng('DATE_NO_YEAR'));
    expect(parseDateCell('9-30')).toEqual(ng('DATE_NO_YEAR'));
    expect(parseDateCell('09/30')).toEqual(ng('DATE_NO_YEAR'));
  });

  it('実在しない日付・形式の誤りは DATE_INVALID、年の範囲外は DATE_OUT_OF_RANGE', () => {
    expect(parseDateCell('2026/13/40')).toEqual(ng('DATE_INVALID'));
    expect(parseDateCell('2026/2/30')).toEqual(ng('DATE_INVALID'));
    expect(parseDateCell('2026/9/30 9:00')).toEqual(ng('DATE_INVALID'));
    expect(parseDateCell('9月30日')).toEqual(ng('DATE_INVALID'));
    expect(parseDateCell('abc')).toEqual(ng('DATE_INVALID'));
    expect(parseDateCell('26/9/30')).toEqual(ng('DATE_INVALID'));
    expect(parseDateCell('1999/12/31')).toEqual(ng('DATE_OUT_OF_RANGE'));
    expect(parseDateCell('2100/1/1')).toEqual(ng('DATE_OUT_OF_RANGE'));
    expect(parseDateCell('99999999999')).toEqual(ng('DATE_INVALID'));
    expect(parseDateCell('20260930')).toEqual(ng('DATE_OUT_OF_RANGE'));
  });
});

describe('日時（開始日時・終了日時。日本時間）', () => {
  it.each([
    ['2026/9/15 9:00', '2026-09-15T09:00:00+09:00'],
    ['2026-09-15 09:00', '2026-09-15T09:00:00+09:00'],
    ['2026-09-15T09:00', '2026-09-15T09:00:00+09:00'],
    ['2026-09-15 09:00:00', '2026-09-15T09:00:00+09:00'],
    ['2026-09-15 23:59', '2026-09-15T23:59:00+09:00'],
    ['2026-09-15  9:05', '2026-09-15T09:05:00+09:00'],
    ['2026/9/15', '2026-09-15T00:00:00+09:00'], // 日付だけ → 00:00
    ['2000-01-01 00:00', '2000-01-01T00:00:00+09:00'],
    ['2099-12-31 23:59', '2099-12-31T23:59:00+09:00'],
  ])('%s', (input, expected) => {
    expect(parseDateTimeCell(input)).toEqual(ok(expected));
  });

  it('秒は 00 だけ。00 以外・時刻の範囲外・タイムゾーン付きは DATETIME_INVALID', () => {
    expect(parseDateTimeCell('2026-09-15 09:00:30')).toEqual(ng('DATETIME_INVALID'));
    expect(parseDateTimeCell('2026-09-15 24:00')).toEqual(ng('DATETIME_INVALID'));
    expect(parseDateTimeCell('2026-09-15 09:60')).toEqual(ng('DATETIME_INVALID'));
    expect(parseDateTimeCell('2026-09-15T09:00+09:00')).toEqual(ng('DATETIME_INVALID'));
    expect(parseDateTimeCell('2026-09-15T09:00Z')).toEqual(ng('DATETIME_INVALID'));
    expect(parseDateTimeCell('abc')).toEqual(ng('DATETIME_INVALID'));
    expect(parseDateTimeCell('9:00')).toEqual(ng('DATETIME_INVALID'));
  });

  it('年がない形は DATE_NO_YEAR、実在しない日付は DATE_INVALID、範囲外は DATE_OUT_OF_RANGE', () => {
    expect(parseDateTimeCell('9/15 9:00')).toEqual(ng('DATE_NO_YEAR'));
    expect(parseDateTimeCell('9/15')).toEqual(ng('DATE_NO_YEAR'));
    expect(parseDateTimeCell('2026/2/30 9:00')).toEqual(ng('DATE_INVALID'));
    expect(parseDateTimeCell('1999/12/31 9:00')).toEqual(ng('DATE_OUT_OF_RANGE'));
    expect(parseDateTimeCell('2100/1/1 9:00')).toEqual(ng('DATE_OUT_OF_RANGE'));
  });

  it('Excel の日時シリアル値：小数部を時刻にして最も近い分に丸める（浮動小数点の誤差を吸収）', () => {
    expect(parseDateTimeCell('46280.375')).toEqual(ok('2026-09-15T09:00:00+09:00')); // 設計 5.3 の例
    // 9:00 を 59.99 秒側に外した値（…8.99999 → 9:00）
    expect(parseDateTimeCell('46280.37499999')).toEqual(ok('2026-09-15T09:00:00+09:00'));
    expect(parseDateTimeCell('46280.375000001')).toEqual(ok('2026-09-15T09:00:00+09:00'));
    expect(parseDateTimeCell('46280')).toEqual(ok('2026-09-15T00:00:00+09:00'));
    expect(parseDateTimeCell('46280.9997')).toEqual(ok('2026-09-16T00:00:00+09:00')); // 丸めで翌日 0:00
    expect(parseDateTimeCell('46280.9996')).toEqual(ok('2026-09-15T23:59:00+09:00'));
  });

  it('範囲の終わり：2099-12-31 の丸めで翌日（2100 年）になる値は範囲外', () => {
    expect(parseDateTimeCell('73050.9997')).toEqual(ng('DATE_OUT_OF_RANGE'));
  });
});

describe('工数', () => {
  it.each([
    ['0', '0.00'],
    ['8', '8.00'],
    ['1.5', '1.50'],
    ['0.25', '0.25'],
    ['999.99', '999.99'],
    ['007', '7.00'],
    ['1.500', '1.50'], // 余分な 0 は値が変わらないので受ける
    ['８．５', '8.50'], // 全角
    [' 2.25 ', '2.25'],
    ['.5', null],
  ])('%s', (input, expected) => {
    const r = parseHoursCell(input);
    if (expected === null) expect(r).toEqual(ng('HOURS_INVALID'));
    else expect(r).toEqual(ok(expected));
  });

  it('範囲：負は HOURS_RANGE、1000 以上も HOURS_RANGE（境界 999.99 は受ける）', () => {
    expect(parseHoursCell('-1')).toEqual(ng('HOURS_RANGE'));
    expect(parseHoursCell('-0')).toEqual(ng('HOURS_RANGE'));
    expect(parseHoursCell('1000')).toEqual(ng('HOURS_RANGE'));
    expect(parseHoursCell('999.995')).toEqual(ng('HOURS_SCALE'));
    expect(parseHoursCell('1000.00')).toEqual(ng('HOURS_RANGE'));
    expect(parseHoursCell('9999999')).toEqual(ng('HOURS_RANGE'));
  });

  it('小数第 3 位以下に 0 以外があれば HOURS_SCALE（丸めない）', () => {
    expect(parseHoursCell('1.234')).toEqual(ng('HOURS_SCALE'));
    expect(parseHoursCell('0.001')).toEqual(ng('HOURS_SCALE'));
    expect(parseHoursCell('1.5001')).toEqual(ng('HOURS_SCALE'));
  });

  it('数値でないものは HOURS_INVALID（符号 +・指数・カンマ・単位・空白の中）', () => {
    for (const s of ['abc', '1e3', '1,000', '8h', '+8', '1 2', '1.', '--1', 'NaN', 'Infinity']) {
      expect(parseHoursCell(s)).toEqual(ng('HOURS_INVALID'));
    }
  });

  it('浮動小数点に変換しない：0.1 + 0.2 のような値も文字列のまま', () => {
    expect(parseHoursCell('0.30')).toEqual(ok('0.30'));
    expect(parseHoursCell('123.45')).toEqual(ok('123.45'));
  });
});

describe('進捗率', () => {
  it('0〜100 の整数。境界を含む', () => {
    expect(parseProgressCell('0')).toEqual(ok(0));
    expect(parseProgressCell('100')).toEqual(ok(100));
    expect(parseProgressCell('50')).toEqual(ok(50));
    expect(parseProgressCell('５０')).toEqual(ok(50));
    expect(parseProgressCell('101')).toEqual(ng('PROGRESS_INVALID'));
    expect(parseProgressCell('-1')).toEqual(ng('PROGRESS_INVALID'));
    expect(parseProgressCell('50%')).toEqual(ng('PROGRESS_INVALID'));
    expect(parseProgressCell('50.5')).toEqual(ng('PROGRESS_INVALID'));
    expect(parseProgressCell('abc')).toEqual(ng('PROGRESS_INVALID'));
    expect(parseProgressCell('1000')).toEqual(ng('PROGRESS_INVALID'));
  });
});
