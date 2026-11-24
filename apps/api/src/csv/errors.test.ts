import { describe, expect, it } from 'vitest';
import { makeRowError } from './errors.js';

// [TC-C04] 取り込みのエラーの文言（API 5.4・REQ-049）：行の有無・No. の有無・値の切り詰め・理由の引数
describe('makeRowError', () => {
  it('[TC-C04a] 行あり：「N行目（No.x）：項目＋理由」。No. が空や null なら（No.）を付けない', () => {
    const base = { row: 5, field: 'タスク', value: 'v', code: 'REQUIRED' as const };
    expect(makeRowError({ ...base, no: '12' }).message).toBe(
      '5行目（No.12）：タスクが空です（必須です）',
    );
    expect(makeRowError({ ...base, no: '' }).message).toBe('5行目：タスクが空です（必須です）');
    expect(makeRowError({ ...base, no: null }).message).toBe('5行目：タスクが空です（必須です）');
  });

  it('[TC-C04b] ファイル全体（row なし）は理由だけ。CSV_ と案件区分の競合は項目名を付けない', () => {
    const e = makeRowError({ row: null, no: null, field: null, value: null, code: 'CSV_TIMEOUT' });
    expect(e.message).toBe('解析に時間がかかりすぎました。行数を減らして分けて取り込んでください');
    expect(e.hint).toBeUndefined();
    const f = makeRowError({
      row: 2,
      no: null,
      field: '案件区分',
      value: 'x',
      code: 'CSV_ROW_COLUMN_COUNT',
    });
    expect(f.message).toBe('2行目：列の数が見出しより多いです');
    const c = makeRowError({
      row: 3,
      no: '1',
      field: '案件区分',
      value: 'A',
      code: 'PROJECT_CATEGORY_CONFLICT',
      params: { conflict: 'A と B' },
    });
    expect(c.message).toBe('3行目（No.1）：同じ案件名で案件区分が異なります（A と B）');
    expect(c.hint).toBeDefined();
  });

  it('[TC-C04c] 引数なしの理由の既定値（max=0・状態一覧なし・conflict 空・length 0）', () => {
    const m = (code: Parameters<typeof makeRowError>[0]['code']) =>
      makeRowError({ row: 2, no: null, field: 'F', value: null, code }).message;
    expect(m('TOO_LONG')).toBe('2行目：Fが長すぎます（0文字以内）');
    expect(m('STATUS_UNKNOWN')).toBe('2行目：Fが設定にない値です（設定済み：）');
    expect(m('PROJECT_CATEGORY_CONFLICT')).toBe('2行目：同じ案件名で案件区分が異なります（）');
    expect(m('CSV_TOO_MANY_COLUMNS')).toContain('（1行あたり 0 列まで）');
    expect(m('IMPORT_MEMO_OVERFLOW')).toContain('追記すると 0 文字');
  });

  it('[TC-C04d] 元の値は先頭 100 文字（コードポイント）まで。100 文字は切らず、101 文字は切る', () => {
    const mk = (v: string | null) =>
      makeRowError({ row: 2, no: null, field: 'F', value: v, code: 'TOO_LONG' }).value;
    expect(mk(null)).toBeNull();
    expect(mk('a'.repeat(100))).toBe('a'.repeat(100));
    expect(mk('a'.repeat(101))).toBe('a'.repeat(100));
    // サロゲートペア（1 文字が 2 単位）：100 文字を超えたら 100 文字で切る。ペアの途中で切らない
    const emoji = '𠮷'.repeat(150);
    expect(Array.from(mk(emoji) ?? '')).toHaveLength(100);
    expect(mk('𠮷'.repeat(100))).toBe('𠮷'.repeat(100));
    // 200 単位を超える巨大な値でも先頭 100 文字
    expect(mk('b'.repeat(5_000_000))).toBe('b'.repeat(100));
  });
});
