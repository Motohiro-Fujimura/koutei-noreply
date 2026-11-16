import type { Role, SettingsResponse } from '../shared';
import type { KanbanResponse, Task, TaskListItem, TaskListResponse } from '../features/tasks/types';
import { makeSession, type ApiHandler } from './helpers';

export const TID = '4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
export const PID = '3f6c1e0a-5b7d-4c2e-9a41-0d8b6e2f7a10';
export const NOW = '2026-11-01T10:00:00+09:00';
/** 状態・担当者の ID（URL の絞り込みは UUID の形だけを API へ送るため、UUID にする。RV3-002） */
export const S1 = '5a000000-0000-4000-8000-000000000001';
export const S2 = '5a000000-0000-4000-8000-000000000002';
export const S3 = '5a000000-0000-4000-8000-000000000003';
export const S4 = '5a000000-0000-4000-8000-000000000004';
export const U1 = '7b000000-0000-4000-8000-000000000001';
export const U2 = '7b000000-0000-4000-8000-000000000002';

export const SETTINGS: SettingsResponse = {
  cursor: 1,
  today: '2026-11-14',
  statuses: [
    { id: S1, name: '未対応', isDone: false, sortOrder: 1, version: 1 },
    { id: S2, name: '対応中', isDone: false, sortOrder: 2, version: 1 },
    { id: S3, name: '対応済み', isDone: false, sortOrder: 3, version: 1 },
    { id: S4, name: '完了', isDone: true, sortOrder: 4, version: 1 },
  ],
  categories: [],
  dueSoonDays: { value: 3, version: 1 },
};

export function task(over: Partial<Task> = {}): Task {
  return {
    id: TID,
    project: {
      id: PID,
      name: '基幹システム更新',
      isArchived: false,
      category: { id: 'c1', name: '新規開発' },
    },
    process: { id: 'pr1', name: '設計' },
    name: '設計レビューの実施',
    status: { id: S2, name: '対応中', isDone: false },
    plannedStartDate: '2026-12-01',
    plannedEndDate: '2026-12-05',
    plannedHours: '8.00',
    actualHours: '3.50',
    hoursVariance: '-4.50',
    plannedAssignee: { id: U1, displayName: '担当者A' },
    actualAssignee: null,
    actualStartAt: '2026-11-10T09:00:00+09:00',
    actualEndAt: null,
    progress: 60,
    lastUpdatedBy: { id: U2, displayName: '担当者B' },
    updatedAt: '2026-11-14T10:32:00+09:00',
    version: 5,
    memo: '元のメモ',
    createdBy: { id: U1, displayName: '担当者A' },
    createdAt: NOW,
    ...over,
  };
}

export function listItem(over: Partial<TaskListItem> & { id: string; no: number }): TaskListItem {
  const { memo: _memo, createdBy: _by, createdAt: _at, ...base } = task();
  void _memo;
  void _by;
  void _at;
  return { ...base, ...over };
}

export const MEMBERS = {
  items: [
    { user: { id: U1, displayName: '担当者A', isActive: true }, addedAt: NOW },
    { user: { id: U2, displayName: '担当者B', isActive: true }, addedAt: NOW },
  ],
};
export const PROCESSES = {
  items: [
    {
      id: 'pr1',
      projectId: PID,
      name: '設計',
      sortOrder: 1,
      version: 1,
      updatedAt: NOW,
      lastUpdatedBy: null,
      taskCount: 1,
    },
    {
      id: 'pr2',
      projectId: PID,
      name: '製造',
      sortOrder: 2,
      version: 1,
      updatedAt: NOW,
      lastUpdatedBy: null,
      taskCount: 0,
    },
  ],
};

export function projectsBody(archived = false) {
  return {
    cursor: 1,
    items: [
      {
        id: PID,
        name: '基幹システム更新',
        category: { id: 'c1', name: '新規開発' },
        description: null,
        startDate: null,
        endDate: null,
        isArchived: archived,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        lastUpdatedBy: null,
        version: 1,
        memberCount: 2,
        taskCount: 1,
        progressPercent: 60,
      },
    ],
  };
}

export const DIRECTORY = {
  items: [
    { id: U1, displayName: '担当者A', isActive: true },
    { id: U2, displayName: '担当者B', isActive: true },
  ],
};

/** 共通の API の応答（セッション・設定・プロジェクト・メンバー・工程・名簿） */
export function baseRoutes(role: Role = 'member', archived = false): Record<string, ApiHandler> {
  return {
    'GET /auth/session': () => makeSession(role),
    'GET /settings': () => SETTINGS,
    'GET /projects': () => projectsBody(archived),
    [`GET /projects/${PID}/members`]: () => MEMBERS,
    [`GET /projects/${PID}/processes`]: () => PROCESSES,
    'GET /users/directory': () => DIRECTORY,
    'GET /notices/active': () => ({ items: [] }),
  };
}

export function conflictBody(currentTask: Task | null, deleted = false) {
  return {
    conflict: {
      resource: 'task',
      id: TID,
      deleted,
      currentVersion: currentTask?.version ?? 0,
      lastUpdatedBy: { id: U2, displayName: '担当者B' },
      lastUpdatedAt: '2026-11-14T10:32:00+09:00',
      current: currentTask,
    },
  };
}

export function listBody(
  items: TaskListItem[],
  over: Partial<TaskListResponse> = {},
): TaskListResponse {
  return {
    items,
    total: items.length,
    limit: 1000,
    offset: 0,
    cursor: 10,
    today: '2026-11-14',
    dueSoonDays: 3,
    ...over,
  };
}

export function kanbanBody(archived = false): KanbanResponse {
  const card = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    version: 3,
    project: { id: PID, name: '基幹システム更新', isArchived: archived },
    category: { id: 'c1', name: '新規開発' },
    name,
    plannedEndDate: '2026-12-01',
    plannedAssignee: { id: U1, displayName: '担当者A' },
    actualAssignee: null,
    plannedHours: '8.00',
    actualHours: null,
    hoursVariance: null,
    progress: 40,
    ...extra,
  });
  const col = (i: number, cards: ReturnType<typeof card>[]) => {
    const s = SETTINGS.statuses[i];
    return {
      status: {
        id: s?.id ?? '',
        name: s?.name ?? '',
        isDone: s?.isDone ?? false,
        sortOrder: i + 1,
      },
      count: cards.length,
      cards,
    };
  };
  return {
    cursor: 10,
    today: '2026-11-14',
    dueSoonDays: 3,
    columns: [
      col(0, [card('t1', 'タスク1'), card('t2', 'タスク2')]),
      col(1, [card('t3', 'タスク3', { plannedEndDate: '2026-11-10' })]),
      col(2, []),
      col(3, []),
    ],
  };
}
