/**
 * タスクの選択列と、API の形（API 2.2 の Task・TaskListItem、4.5 のかんばんのカード）への変換。
 * 一覧・かんばん・詳細・登録・編集・移動が同じ選択列を使う（応答の形をそろえる）。
 */
import {
  hoursVariance,
  toDateOnly,
  toJstIso,
  type KanbanCard,
  type Task,
  type TaskListItem,
} from '@app/shared';
import type { Prisma } from '../db/client.js';

const USER_REF = { select: { id: true, displayName: true } } as const;

export const TASK_SELECT = {
  id: true,
  projectId: true,
  processId: true,
  name: true,
  statusId: true,
  plannedStartDate: true,
  plannedEndDate: true,
  plannedHours: true,
  actualHours: true,
  plannedAssigneeId: true,
  actualAssigneeId: true,
  actualStartAt: true,
  actualEndAt: true,
  progress: true,
  memo: true,
  sortKey: true,
  createdAt: true,
  updatedAt: true,
  version: true,
  deletedAt: true,
  project: {
    select: {
      id: true,
      name: true,
      isArchived: true,
      category: { select: { id: true, name: true } },
    },
  },
  process: { select: { id: true, name: true } },
  status: { select: { id: true, name: true, isDone: true, sortOrder: true } },
  plannedAssignee: USER_REF,
  actualAssignee: USER_REF,
  createdBy: USER_REF,
  updatedBy: USER_REF,
} as const satisfies Prisma.TaskSelect;

export type TaskRow = Prisma.TaskGetPayload<{ select: typeof TASK_SELECT }>;

const PROJECT_REF = {
  select: {
    id: true,
    name: true,
    isArchived: true,
    category: { select: { id: true, name: true } },
  },
} as const;

/**
 * 一覧（#33）の選択列。メモ（最大2,000字）・作成者・作成日時・順序キー・論理削除日時など、一覧の応答に出さない
 * 詳細用の列は読まない（RV3-008。NFR-001）。
 */
export const LIST_SELECT = {
  id: true,
  name: true,
  plannedStartDate: true,
  plannedEndDate: true,
  plannedHours: true,
  actualHours: true,
  actualStartAt: true,
  actualEndAt: true,
  progress: true,
  updatedAt: true,
  version: true,
  project: PROJECT_REF,
  process: { select: { id: true, name: true } },
  status: { select: { id: true, name: true, isDone: true, sortOrder: true } },
  plannedAssignee: USER_REF,
  actualAssignee: USER_REF,
  updatedBy: USER_REF,
} as const satisfies Prisma.TaskSelect;

export type ListRow = Prisma.TaskGetPayload<{ select: typeof LIST_SELECT }>;

/** かんばん（#41）のカードの選択列。カードに出す項目と、列に振り分ける statusId だけ（RV3-008）。 */
export const CARD_SELECT = {
  id: true,
  statusId: true,
  name: true,
  plannedEndDate: true,
  plannedHours: true,
  actualHours: true,
  progress: true,
  version: true,
  project: PROJECT_REF,
  plannedAssignee: USER_REF,
  actualAssignee: USER_REF,
} as const satisfies Prisma.TaskSelect;

export type CardRow = Prisma.TaskGetPayload<{ select: typeof CARD_SELECT }>;

const dateOrNull = (d: Date | null): string | null => (d === null ? null : toDateOnly(d));
const jstOrNull = (d: Date | null): string | null => (d === null ? null : toJstIso(d));
/** numeric(5,2) は小数2桁の文字列で返す（浮動小数点にしない。API 2.1）。 */
const hoursOrNull = (d: { toFixed: (n: number) => string } | null): string | null =>
  d === null ? null : d.toFixed(2);

function listFields(row: ListRow) {
  const plannedHours = hoursOrNull(row.plannedHours);
  const actualHours = hoursOrNull(row.actualHours);
  return {
    id: row.id,
    project: {
      id: row.project.id,
      name: row.project.name,
      isArchived: row.project.isArchived,
      category: row.project.category,
    },
    process: row.process,
    name: row.name,
    status: { id: row.status.id, name: row.status.name, isDone: row.status.isDone },
    plannedStartDate: dateOrNull(row.plannedStartDate),
    plannedEndDate: dateOrNull(row.plannedEndDate),
    plannedHours,
    actualHours,
    hoursVariance: hoursVariance(plannedHours, actualHours),
    plannedAssignee: row.plannedAssignee,
    actualAssignee: row.actualAssignee,
    actualStartAt: jstOrNull(row.actualStartAt),
    actualEndAt: jstOrNull(row.actualEndAt),
    progress: row.progress,
    lastUpdatedBy: row.updatedBy,
    updatedAt: toJstIso(row.updatedAt),
    version: row.version,
  };
}

/** 詳細・登録・編集・移動の応答（no はない。memo・createdBy・createdAt を含む）。 */
export function toTaskDto(row: TaskRow): Task {
  return {
    ...listFields(row),
    memo: row.memo,
    createdBy: row.createdBy,
    createdAt: toJstIso(row.createdAt),
  };
}

/** 一覧の1件。`no` は並べ替え後の結果の1からの連番（呼び出し側が渡す）。memo は含まない。 */
export function toTaskListItem(row: ListRow, no: number): TaskListItem {
  return { ...listFields(row), no };
}

/** かんばんのカード（REQ-030 の10項目＋id・version）。 */
export function toKanbanCard(row: CardRow): KanbanCard {
  const plannedHours = hoursOrNull(row.plannedHours);
  const actualHours = hoursOrNull(row.actualHours);
  return {
    id: row.id,
    version: row.version,
    project: { id: row.project.id, name: row.project.name, isArchived: row.project.isArchived },
    category: row.project.category,
    name: row.name,
    plannedEndDate: dateOrNull(row.plannedEndDate),
    plannedAssignee: row.plannedAssignee,
    actualAssignee: row.actualAssignee,
    plannedHours,
    actualHours,
    hoursVariance: hoursVariance(plannedHours, actualHours),
    progress: row.progress,
  };
}
