import { describe, expect, it } from 'vitest';
import {
  compareMigrationRow,
  type MigrationExpectation,
  type MigrationRow,
} from './migration-compare.js';

const row = (v: Partial<MigrationRow> = {}): MigrationRow => ({
  案件区分: '新規開発',
  案件名: 'A',
  タスク: 'T',
  進捗ステータス: '対応中',
  予定納期: '',
  '予定工数(h)': '',
  予定担当者: '',
  実担当者: '',
  開始日時: '',
  終了日時: '',
  '実工数(h)': '',
  '予実差異工数(h)': '',
  ...v,
});
const expected: MigrationExpectation = {
  defaultStatus: '未対応',
  assignee: (name) => (name === '山田太郎' ? '山田太郎' : ''),
};
const diff = (a: Partial<MigrationRow>, b: Partial<MigrationRow>): string[] =>
  compareMigrationRow(row(a), row(b), expected);

describe('移行の比べ方（API 5.2.4(5)。暫定）', () => {
  it('同じ値の別の書き方は一致：日付・日時・工数・予実差異は値として比べる', () => {
    expect(
      diff(
        {
          予定納期: '2026/9/30',
          '予定工数(h)': '8',
          開始日時: '2026/9/15 9:00',
          終了日時: '2026/9/15 17:30',
          '実工数(h)': '7.5',
          '予実差異工数(h)': '-0.5',
        },
        {
          予定納期: '2026-09-30',
          '予定工数(h)': '8.00',
          開始日時: '2026-09-15 09:00',
          終了日時: '2026-09-15 17:30',
          '実工数(h)': '7.50',
          '予実差異工数(h)': '-0.50',
        },
      ),
    ).toEqual([]);
  });

  it('日付のシリアル値は、同じ日の文字と一致する。空どうしは一致、片方だけ空は不一致', () => {
    expect(diff({ 予定納期: '46295' }, { 予定納期: '2026-09-30' })).toEqual([]);
    expect(diff({ 予定納期: '46295' }, { 予定納期: '2026-10-01' })).toHaveLength(1);
    expect(diff({ 予定納期: '' }, { 予定納期: '' })).toEqual([]);
    expect(diff({ '予定工数(h)': '4' }, { '予定工数(h)': '' })).toHaveLength(1);
  });

  it('値が違えば報告する：工数・日時・差異。10 進で比べる（0.1 + 0.2 のような誤差を作らない）', () => {
    expect(diff({ '実工数(h)': '7.5' }, { '実工数(h)': '7.51' })).toHaveLength(1);
    expect(diff({ 開始日時: '2026/9/15 9:00' }, { 開始日時: '2026-09-15 09:01' })).toHaveLength(1);
    expect(diff({ '予実差異工数(h)': '-0.5' }, { '予実差異工数(h)': '0.50' })).toHaveLength(1);
    expect(diff({ '予実差異工数(h)': '1.500' }, { '予実差異工数(h)': '1.50' })).toEqual([]);
    expect(diff({ '予実差異工数(h)': 'abc' }, { '予実差異工数(h)': 'abc' })).toHaveLength(1);
  });

  it("文字列の列は、出力側に U をかけてから比べる（先頭の ' を外す）。前後の全角空白は除く", () => {
    expect(diff({ タスク: '=SUM(A1)' }, { タスク: "'=SUM(A1)" })).toEqual([]);
    expect(diff({ タスク: "'=x" }, { タスク: "''=x" })).toEqual([]);
    expect(diff({ タスク: '-保留' }, { タスク: "'-保留" })).toEqual([]);
    // 元が ' で始まらないのに出力が ' で始まる値（E の付け忘れの逆）は、U をかけても一致しない。
    expect(diff({ タスク: 'abc' }, { タスク: "'abc" })).toHaveLength(1);
    expect(diff({ タスク: '\u3000設計\u3000' }, { タスク: '設計' })).toEqual([]);
    expect(diff({ タスク: '設計' }, { タスク: '設計 2' })).toHaveLength(1);
  });

  it('取り込みで値が決まる列：状態が空なら先頭の状態、担当者は期待値（一致した名前は表示名、未設定は空）', () => {
    expect(diff({ 進捗ステータス: '' }, { 進捗ステータス: '未対応' })).toEqual([]);
    expect(diff({ 進捗ステータス: '' }, { 進捗ステータス: '完了' })).toHaveLength(1);
    expect(diff({ 予定担当者: '山田太郎' }, { 予定担当者: '山田太郎' })).toEqual([]);
    expect(diff({ 実担当者: '未登録' }, { 実担当者: '' })).toEqual([]); // 未設定にした名前は空
    expect(diff({ 実担当者: '未登録' }, { 実担当者: '山田太郎' })).toHaveLength(1);
  });
});
