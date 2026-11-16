import { describe, expect, it } from 'vitest';
import {
  diffTask,
  formatHistoryDateTime,
  updateHistoryRows,
  type TaskValues,
} from './task-history.js';

const base: TaskValues = {
  name: 'タスク',
  statusId: 's1',
  statusName: '未対応',
  processId: 'p1',
  processName: '設計',
  plannedStartDate: '2026-12-01',
  plannedEndDate: '2026-12-10',
  plannedHours: '8.00',
  actualHours: null,
  plannedAssigneeId: 'u1',
  actualAssigneeId: null,
  actualStartAt: new Date('2026-12-01T00:00:00Z'), // 日本時間 09:00
  actualEndAt: null,
  progress: 0,
  memo: null,
};

describe('diffTask（データ編 2.10）', () => {
  it('何も変わらなければ空', () => {
    expect(diffTask(base, { ...base })).toEqual([]);
  });

  it('変わった項目だけを、項目名・変更前・変更後で返す', () => {
    const changes = diffTask(base, { ...base, name: '新しい名前', memo: '一行目\n二行目' });
    expect(changes).toEqual([
      { fieldName: 'name', oldValue: 'タスク', newValue: '新しい名前' },
      { fieldName: 'memo', oldValue: null, newValue: '一行目\n二行目' },
    ]);
  });

  it('状態・工程は名前で記録する（工程なしは null）', () => {
    expect(
      diffTask(base, {
        ...base,
        statusId: 's2',
        statusName: '対応中',
        processId: null,
        processName: null,
      }),
    ).toEqual([
      { fieldName: 'status', oldValue: '未対応', newValue: '対応中' },
      { fieldName: 'process', oldValue: '設計', newValue: null },
    ]);
  });

  it('担当者は利用者 ID、日時は日本時間の yyyy-mm-dd hh:mm、工数は小数2桁、進捗率は文字列', () => {
    const changes = diffTask(base, {
      ...base,
      plannedAssigneeId: null,
      actualAssigneeId: 'u2',
      actualStartAt: new Date('2026-12-01T00:30:00Z'),
      actualEndAt: new Date('2026-12-01T08:00:00Z'),
      plannedHours: '8.50',
      actualHours: '0.00',
      progress: 40,
    });
    expect(changes).toEqual([
      { fieldName: 'plannedHours', oldValue: '8.00', newValue: '8.50' },
      { fieldName: 'actualHours', oldValue: null, newValue: '0.00' },
      { fieldName: 'plannedAssignee', oldValue: 'u1', newValue: null },
      { fieldName: 'actualAssignee', oldValue: null, newValue: 'u2' },
      { fieldName: 'actualStartAt', oldValue: '2026-12-01 09:00', newValue: '2026-12-01 09:30' },
      { fieldName: 'actualEndAt', oldValue: null, newValue: '2026-12-01 17:00' },
      { fieldName: 'progress', oldValue: '0', newValue: '40' },
    ]);
  });

  it('日時は同じ時刻なら（別の Date でも）変更なし', () => {
    expect(
      diffTask(base, { ...base, actualStartAt: new Date(base.actualStartAt?.getTime() ?? 0) }),
    ).toEqual([]);
  });

  it('完了扱いの状態への変更は、状態と進捗率の2行（REQ-019）', () => {
    const changes = diffTask(base, {
      ...base,
      statusId: 's5',
      statusName: '完了',
      progress: 100,
    });
    expect(changes.map((c) => c.fieldName)).toEqual(['status', 'progress']);
  });

  it('並び順・版番号など履歴の項目にないものは比較しない', () => {
    // TaskValues は並び順を持たない（履歴に残さない）。同じ値なら空。
    expect(diffTask(base, base)).toEqual([]);
  });
});

describe('updateHistoryRows・formatHistoryDateTime', () => {
  it('update の行を、対象のタスクとプロジェクトつきで作る', () => {
    const rows = updateHistoryRows({
      taskId: 't1',
      projectId: 'pr1',
      changes: [{ fieldName: 'name', oldValue: 'a', newValue: 'b' }],
    });
    expect(rows).toEqual([
      {
        entityType: 'task',
        entityId: 't1',
        projectId: 'pr1',
        operation: 'update',
        fieldName: 'name',
        oldValue: 'a',
        newValue: 'b',
      },
    ]);
  });

  it('日時の表記：日本時間の分まで。null はそのまま', () => {
    expect(formatHistoryDateTime(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01-01 00:00');
    expect(formatHistoryDateTime(null)).toBeNull();
  });
});
