import { describe, expect, it } from 'vitest';
import {
  adoptedValues,
  apiValue,
  compareRows,
  createBody,
  emptyTaskValues,
  normalizeForCompare,
  patchBody,
  toLocalInput,
  validateTask,
  type TaskValues,
} from './taskValues';

const v = (over: Partial<TaskValues> = {}) =>
  emptyTaskValues({ name: '設計', projectId: 'p1', statusId: 's1', ...over });
const check = (values: TaskValues) => validateTask(values, { isCreate: false });

describe('入力の検査（設計 7.9.3）', () => {
  it('必須', () => {
    const e = validateTask(emptyTaskValues(), { isCreate: true });
    expect(e.name).toContain('タスク名が入力されていません');
    expect(e.projectId).toContain('プロジェクトが選択されていません');
    expect(e.statusId).toContain('状態が選択されていません');
    expect(check(emptyTaskValues({ name: 'a', statusId: 's' }))).toEqual({});
  });
  it('タスク名は100文字（コードポイント）まで', () => {
    expect(check(v({ name: 'あ'.repeat(100) })).name).toBeUndefined();
    expect(check(v({ name: '😀'.repeat(101) })).name).toContain('現在 101 文字');
  });
  it('日付の順序の誤りは両方の欄に出す', () => {
    const e = check(v({ plannedStartDate: '2026-12-10', plannedEndDate: '2026-12-01' }));
    expect(e.plannedStartDate).toContain('予定開始日が予定終了日より後');
    expect(e.plannedEndDate).toBe(e.plannedStartDate);
    expect(check(v({ plannedStartDate: '2026-02-30' })).plannedStartDate).toContain(
      '日付として読み取れません',
    );
  });
  it('工数：小数第2位まで・範囲・全角は半角に直して検査', () => {
    expect(check(v({ plannedHours: '１２．５' })).plannedHours).toBeUndefined();
    expect(check(v({ plannedHours: '1.234' })).plannedHours).toContain('小数第2位までです');
    expect(check(v({ actualHours: '1000' })).actualHours).toContain('0以上999.99以下');
    expect(check(v({ actualHours: '-1' })).actualHours).toContain('0以上999.99以下');
  });
  it('実績日時の順序・進捗率・メモ', () => {
    expect(
      check(v({ actualStartAt: '2026-11-10T09:00', actualEndAt: '2026-11-10T08:00' })).actualEndAt,
    ).toContain('終了日時が開始日時より前');
    expect(check(v({ progress: '101' })).progress).toContain('0〜100の整数');
    expect(check(v({ progress: '' })).progress).toBeUndefined();
    expect(check(v({ memo: 'x'.repeat(2001) })).memo).toContain('現在 2,001 文字');
  });
});

describe('API との変換', () => {
  it('日時は日本時間のオフセット付き、空は null、進捗率の空は 0', () => {
    expect(apiValue('actualStartAt', '2026-11-10T09:00')).toBe('2026-11-10T09:00:00+09:00');
    expect(apiValue('actualEndAt', '')).toBeNull();
    expect(apiValue('progress', '')).toBe(0);
    expect(apiValue('progress', '５０')).toBe(50);
    expect(apiValue('plannedHours', ' ８．５ ')).toBe('8.5');
    expect(apiValue('processId', '')).toBeNull();
    expect(toLocalInput('2026-11-10T09:00:00+09:00')).toBe('2026-11-10T09:00');
    expect(toLocalInput('2026-11-10T00:00:00Z')).toBe('2026-11-10T09:00');
  });
  it('PATCH は変えた項目だけ＋版番号。プロジェクトは送らない', () => {
    expect(patchBody(v({ name: '新', memo: '' }), ['name', 'memo', 'projectId'], 7)).toEqual({
      version: 7,
      name: '新',
      memo: null,
    });
  });
  it('POST は空の項目を送らない', () => {
    expect(createBody(v({ plannedHours: '8' }))).toEqual({
      name: '設計',
      projectId: 'p1',
      statusId: 's1',
      plannedHours: '8',
      progress: 0,
    });
  });
});

describe('競合の比較の正規化（RV3-017）', () => {
  it('工数・進捗率は、書き方が違っても同じ値なら違いとして出さない', () => {
    const base = v({ plannedHours: '1.5', actualHours: '', progress: '0' });
    const latest = { ...base, plannedHours: '1.50', actualHours: '', progress: '０' };
    expect(compareRows(base, base, latest)).toEqual([]);
    expect(normalizeForCompare('plannedHours', '１．５')).toBe('1.50');
    expect(normalizeForCompare('plannedHours', '8')).toBe('8.00');
    expect(normalizeForCompare('progress', ' 050 ')).toBe('50');
    expect(normalizeForCompare('progress', '')).toBe('0');
    // 形が正しくない入力はそのまま（違う値）
    expect(normalizeForCompare('plannedHours', 'abc')).toBe('abc');
    const diff = compareRows(base, base, { ...base, plannedHours: '1.51' });
    expect(diff.map((r) => r.key)).toEqual(['plannedHours']);
  });
});

describe('競合の項目比較（DES-125）', () => {
  const base = v({ plannedEndDate: '2026-12-01', memo: '', plannedHours: '8.00' });
  const mine = { ...base, plannedEndDate: '2026-12-10', plannedHours: '6.00' };
  const latest = { ...base, memo: '再確認が必要', plannedHours: '9.00' };

  it('値が違う項目だけを並べ、採用の初期値を決める', () => {
    const rows = compareRows(mine, base, latest);
    expect(rows.map((r) => r.key).sort()).toEqual(['memo', 'plannedEndDate', 'plannedHours']);
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    // 変えていない項目＝最新
    expect(by['memo']?.initial).toBe('latest');
    expect(by['memo']?.mineChanged).toBe(false);
    // 利用者だけが変えた項目＝あなた
    expect(by['plannedEndDate']?.initial).toBe('mine');
    // 両方が変えた項目＝最新（両方が変更の印）
    expect(by['plannedHours']?.both).toBe(true);
    expect(by['plannedHours']?.initial).toBe('latest');
  });
  it('採用の選択から読み込む内容を作る', () => {
    const rows = compareRows(mine, base, latest);
    const out = adoptedValues(mine, latest, {}, rows);
    expect(out.memo).toBe('再確認が必要');
    expect(out.plannedEndDate).toBe('2026-12-10');
    expect(out.plannedHours).toBe('9.00');
    expect(adoptedValues(mine, latest, { plannedHours: 'mine' }, rows).plannedHours).toBe('6.00');
  });
});
