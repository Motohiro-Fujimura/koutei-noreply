import { describe, expect, it } from 'vitest';
import { arrangeErrors, fieldNames, reasonOf, shortenValue, splitErrors } from './errors';
import type { FieldError } from '../../shared';

const err = (row: number | null | undefined, field: string | null, message = 'm'): FieldError => ({
  row,
  no: null,
  field,
  value: null,
  code: 'REQUIRED',
  message,
});

// [TC-C06] 取り込みエラーの整理：境界・異常系
describe('csvImport/errors：境界', () => {
  it('[TC-C06h] splitErrors：row が null・undefined はファイル全体。総数は受け取った行数を下回らない', () => {
    const s = splitErrors([err(null, null), err(undefined, null), err(2, 'a'), err(3, 'a')], {
      errorCount: 1,
      errorsTruncated: true,
    });
    expect(s.file).toHaveLength(2);
    expect(s.rows).toHaveLength(2);
    expect(s.total).toBe(2);
    expect(s.truncated).toBe(false);
  });

  it('[TC-C06i] splitErrors：サーバーが切り詰めたとき（総数＞受信数）だけ truncated。数値でない総数は無視', () => {
    const rows = [err(2, 'a')];
    expect(splitErrors(rows, { errorCount: 5, errorsTruncated: true })).toMatchObject({
      total: 5,
      truncated: true,
    });
    expect(splitErrors(rows, { errorCount: 5, errorsTruncated: false }).truncated).toBe(false);
    expect(splitErrors(rows, { errorCount: undefined, errorsTruncated: true })).toMatchObject({
      total: 1,
      truncated: false,
    });
    expect(splitErrors(rows).total).toBe(1);
  });

  it('[TC-C06j] reasonOf：行・No. の前置きを外す。形が違えばそのまま', () => {
    expect(reasonOf({ message: '3行目（No.1）：予定納期が不正' })).toBe('予定納期が不正');
    expect(reasonOf({ message: '3行目：理由' })).toBe('理由');
    expect(reasonOf({ message: 'ファイルが読めません' })).toBe('ファイルが読めません');
  });

  it('[TC-C06k] arrangeErrors：項目で絞り込み（null は絞らない）。行順・項目順。同順位は受信順。row なしは 0 扱い', () => {
    const rows = [
      err(5, 'b', 'x1'),
      err(2, 'b', 'x2'),
      err(2, 'a', 'x3'),
      err(2, 'a', 'x4'),
      err(null, null, 'x5'),
    ];
    expect(arrangeErrors(rows, null, 'row').map((e) => e.message)).toEqual([
      'x5',
      'x2',
      'x3',
      'x4',
      'x1',
    ]);
    expect(arrangeErrors(rows, 'a', 'row').map((e) => e.message)).toEqual(['x3', 'x4']);
    expect(arrangeErrors(rows, null, 'field').map((e) => e.message)).toEqual([
      'x5',
      'x3',
      'x4',
      'x2',
      'x1',
    ]);
    expect(arrangeErrors(rows, '', 'row').map((e) => e.message)).toEqual(['x5']);
  });

  it('[TC-C06l] fieldNames は出現順で重複・空を除く。shortenValue は 40 文字ちょうどは省略しない', () => {
    expect(fieldNames([err(1, 'b'), err(2, null), err(3, 'a'), err(4, 'b')])).toEqual(['b', 'a']);
    expect(shortenValue('あ'.repeat(40))).toBe('あ'.repeat(40));
    expect(shortenValue('あ'.repeat(41))).toBe(`${'あ'.repeat(40)}…`);
    expect(shortenValue('abcdef', 3)).toBe('abc…');
  });
});
