import { describe, expect, it } from 'vitest';
import { messages } from '../../messages';
import { suggestCandidates } from './candidates';
import { arrangeErrors, fieldNames, reasonOf, shortenValue, splitErrors } from './errors';
import { formatSize, MAX_CSV_BYTES, validateCsvFile } from './file';
import type { FieldError } from '../../shared';

const m = messages.csvImport.upload;

const err = (over: Partial<FieldError>): FieldError => ({
  field: '予定納期',
  code: 'DATE_INVALID',
  message: '3行目（No.1）：予定納期の形式が不正です',
  row: 3,
  no: 1,
  value: '2026/13/40',
  ...over,
});

describe('ファイルの画面での検査（設計 7.13.2）', () => {
  it('未選択・拡張子・5MB の順に文言を返す。問題がなければ null', () => {
    expect(validateCsvFile(null)).toBe(m.noFile);
    expect(validateCsvFile({ name: 'tasks.xlsx', size: 10 })).toBe(m.notCsv('tasks.xlsx'));
    expect(validateCsvFile({ name: 'TASKS.CSV', size: MAX_CSV_BYTES })).toBeNull();
    expect(validateCsvFile({ name: 'big.csv', size: Math.round(7.2 * 1024 * 1024) })).toBe(
      m.tooLarge('7.2 MB'),
    );
    expect(validateCsvFile({ name: 'a.csv', size: MAX_CSV_BYTES + 1 })).toContain('5MB');
  });

  it('大きさの表記', () => {
    expect(formatSize(100)).toBe('100 B');
    expect(formatSize(312 * 1024)).toBe('312 KB');
    expect(formatSize(1)).toBe('1 B');
    expect(formatSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});

describe('担当者の候補（設計 7.13.4。空白・全角半角を無視した一致・部分一致）', () => {
  const users = [
    { id: 'u1', displayName: '担当者Y' },
    { id: 'u2', displayName: '山田 太郎' },
    { id: 'u3', displayName: 'ＡＢＣ商事' },
    { id: 'u4', displayName: '別の人' },
  ];
  it('部分一致（元の名前に補足がある）・空白と全角半角の違い・英字の大小を無視する', () => {
    expect(suggestCandidates('担当者Y（営業）', users).map((u) => u.id)).toEqual(['u1']);
    expect(suggestCandidates('山田太郎', users).map((u) => u.id)).toEqual(['u2']);
    expect(suggestCandidates('abc商事', users).map((u) => u.id)).toEqual(['u3']);
    expect(suggestCandidates('山田　太郎様', users).map((u) => u.id)).toEqual(['u2']);
  });
  it('一致しなければ空。空の名前は候補なし', () => {
    expect(suggestCandidates('担当者Z', users)).toEqual([]);
    expect(suggestCandidates('  ', users)).toEqual([]);
  });
});

describe('検査エラーの整理（設計 7.13.3）', () => {
  it('行に結びつかない誤り（row が null）とファイル全体の誤りを分ける', () => {
    const { file, rows } = splitErrors([
      err({}),
      err({ row: null, no: null, field: null, code: 'CSV_HEADER_NOT_FOUND' }),
    ]);
    expect(file).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  it('理由は先頭の「N行目（No.x）：」を除く。形が違えばそのまま', () => {
    expect(reasonOf(err({}))).toBe('予定納期の形式が不正です');
    expect(reasonOf(err({ message: '5行目：状態が不正です' }))).toBe('状態が不正です');
    expect(reasonOf(err({ message: '見出し行が見つかりません' }))).toBe('見出し行が見つかりません');
  });

  it('並べ替え（行番号・項目）と項目の絞り込み。同順位は受け取った順', () => {
    const rows = [
      err({ row: 6, field: '予定工数(h)' }),
      err({ row: 3, field: '予定納期' }),
      err({ row: 5, field: '進捗ステータス' }),
      err({ row: 3, field: '進捗ステータス', code: 'X' }),
    ];
    expect(arrangeErrors(rows, null, 'row').map((e) => e.row)).toEqual([3, 3, 5, 6]);
    expect(arrangeErrors(rows, null, 'row').map((e) => e.code)).toEqual([
      'DATE_INVALID',
      'X',
      'DATE_INVALID',
      'DATE_INVALID',
    ]);
    expect(arrangeErrors(rows, '進捗ステータス', 'row').map((e) => e.row)).toEqual([3, 5]);
    const byField = arrangeErrors(
      [err({ row: 9, field: 'B' }), err({ row: 8, field: 'A' }), err({ row: 2, field: 'B' })],
      null,
      'field',
    );
    expect(byField.map((e) => `${e.field}${e.row}`)).toEqual(['A8', 'B2', 'B9']);
    expect(fieldNames(rows)).toEqual(['予定工数(h)', '予定納期', '進捗ステータス']);
  });

  it('入力されていた値は40文字で省略する（全文は名札）', () => {
    expect(shortenValue('あ'.repeat(40))).toBe('あ'.repeat(40));
    expect(shortenValue('あ'.repeat(41))).toBe(`${'あ'.repeat(40)}…`);
    // サロゲートペア（絵文字）を途中で切らない
    expect(shortenValue('😀'.repeat(41))).toBe(`${'😀'.repeat(40)}…`);
  });
});
