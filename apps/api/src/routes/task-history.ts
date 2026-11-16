/**
 * タスクの変更履歴の行を作る純粋な関数（データ編 2.10。DES-041）。
 * 変更のあった項目ごとに1行（同じ batch_id でまとめて書く）。値の表記：
 *  - 状態・工程はその時点の名前（工程なしは NULL）、日付は yyyy-mm-dd、日時は日本時間の yyyy-mm-dd hh:mm、
 *    工数は小数2桁、担当者は利用者 ID（表示時に表示名へ変換する。匿名化を全画面に反映するため）、進捗率は整数の文字列。
 *  - 並び順（sort_key）・version・change_no・updated_* は項目に含めない。
 */
import { toJstIso } from '@app/shared';
import type { HistoryRow } from '../db/change-history.js';

/** 履歴の比較に使う、タスクの値の写し（保存済みの値と、変更後の値を同じ形で持つ）。 */
export interface TaskValues {
  name: string;
  statusId: string;
  statusName: string;
  processId: string | null;
  processName: string | null;
  plannedStartDate: string | null;
  plannedEndDate: string | null;
  plannedHours: string | null;
  actualHours: string | null;
  plannedAssigneeId: string | null;
  actualAssigneeId: string | null;
  actualStartAt: Date | null;
  actualEndAt: Date | null;
  progress: number;
  memo: string | null;
}

/** 日本時間の `yyyy-mm-dd hh:mm`（履歴の日時の表記）。 */
export function formatHistoryDateTime(d: Date | null): string | null {
  return d === null ? null : toJstIso(d).slice(0, 16).replace('T', ' ');
}

type FieldRule = {
  field: string;
  /** 比較に使う値（同じなら変更なし）。 */
  key: (v: TaskValues) => string | number | null;
  /** 履歴に残す表記。 */
  text: (v: TaskValues) => string | null;
};

/** 履歴の項目名（データ編 2.10 の表）と並び順。 */
const FIELD_RULES: readonly FieldRule[] = [
  { field: 'name', key: (v) => v.name, text: (v) => v.name },
  { field: 'status', key: (v) => v.statusId, text: (v) => v.statusName },
  { field: 'process', key: (v) => v.processId, text: (v) => v.processName },
  {
    field: 'plannedStartDate',
    key: (v) => v.plannedStartDate,
    text: (v) => v.plannedStartDate,
  },
  {
    field: 'plannedEndDate',
    key: (v) => v.plannedEndDate,
    text: (v) => v.plannedEndDate,
  },
  { field: 'plannedHours', key: (v) => v.plannedHours, text: (v) => v.plannedHours },
  { field: 'actualHours', key: (v) => v.actualHours, text: (v) => v.actualHours },
  {
    field: 'plannedAssignee',
    key: (v) => v.plannedAssigneeId,
    text: (v) => v.plannedAssigneeId,
  },
  { field: 'actualAssignee', key: (v) => v.actualAssigneeId, text: (v) => v.actualAssigneeId },
  {
    field: 'actualStartAt',
    key: (v) => v.actualStartAt?.getTime() ?? null,
    text: (v) => formatHistoryDateTime(v.actualStartAt),
  },
  {
    field: 'actualEndAt',
    key: (v) => v.actualEndAt?.getTime() ?? null,
    text: (v) => formatHistoryDateTime(v.actualEndAt),
  },
  { field: 'progress', key: (v) => v.progress, text: (v) => String(v.progress) },
  { field: 'memo', key: (v) => v.memo, text: (v) => v.memo },
];

export interface TaskFieldChange {
  fieldName: string;
  oldValue: string | null;
  newValue: string | null;
}

/** 変更のあった項目だけを返す（値が変わらない項目は記録しない）。 */
export function diffTask(before: TaskValues, after: TaskValues): TaskFieldChange[] {
  const out: TaskFieldChange[] = [];
  for (const rule of FIELD_RULES) {
    if (rule.key(before) === rule.key(after)) continue;
    out.push({ fieldName: rule.field, oldValue: rule.text(before), newValue: rule.text(after) });
  }
  return out;
}

/** 更新（`update`）の履歴の行。 */
export function updateHistoryRows(p: {
  taskId: string;
  projectId: string;
  changes: readonly TaskFieldChange[];
}): HistoryRow[] {
  return p.changes.map((c) => ({
    entityType: 'task',
    entityId: p.taskId,
    projectId: p.projectId,
    operation: 'update',
    fieldName: c.fieldName,
    oldValue: c.oldValue,
    newValue: c.newValue,
  }));
}
