import type { QueryClient } from '@tanstack/react-query';
import { apiFetch, apiPath } from '../../api/client';
import type { ProcessListItem, ProjectListItem, ProjectMember, DirectoryItem } from '../../shared';
import { filtersToQuery, type TaskFilters } from './filters';
import type { KanbanResponse, Task, TaskListResponse } from './types';

export const TASK_LIST_PAGE = 1000;

export const taskKey = (id: string) => ['task', id] as const;
export const TASK_LISTS = ['tasks', 'list'] as const;
export const KANBAN = ['tasks', 'kanban'] as const;

export const taskListKey = (f: TaskFilters) => [...TASK_LISTS, filtersToQuery(f)] as const;
export const kanbanKey = (f: TaskFilters) =>
  [...KANBAN, filtersToQuery(f, { kanban: true })] as const;

export const fetchTaskPage = (f: TaskFilters, offset: number, signal?: AbortSignal) =>
  apiFetch<TaskListResponse>('/tasks', {
    query: { ...filtersToQuery(f), limit: TASK_LIST_PAGE, offset },
    signal,
  });

export const fetchKanban = (f: TaskFilters, signal?: AbortSignal) =>
  apiFetch<KanbanResponse>('/views/kanban', { query: filtersToQuery(f, { kanban: true }), signal });

export const fetchTask = (id: string, signal?: AbortSignal) =>
  apiFetch<Task>(apiPath`/tasks/${id}`, { signal });

export const projectsQuery = {
  queryKey: ['projects', { includeArchived: true }] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch<{ items: ProjectListItem[] }>('/projects', {
      query: { includeArchived: true },
      signal,
    }),
};
export const directoryQuery = {
  queryKey: ['users', 'directory'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch<{ items: DirectoryItem[] }>('/users/directory', { signal }),
};
export const membersQuery = (projectId: string) => ({
  queryKey: ['project', projectId, 'members'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch<{ items: ProjectMember[] }>(apiPath`/projects/${projectId}/members`, { signal }),
});
export const projectProcessesQuery = (projectId: string) => ({
  queryKey: ['project', projectId, 'processes'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch<{ items: ProcessListItem[] }>(apiPath`/projects/${projectId}/processes`, { signal }),
});

/** 自分の書き込みのあと：一覧・かんばん・開いているタスクを取り直す（`/sync` が入るまでの方式。W3-4） */
export function invalidateTaskViews(client: QueryClient, taskId?: string): Promise<unknown> {
  return Promise.all([
    client.invalidateQueries({ queryKey: ['tasks'] }),
    taskId ? client.invalidateQueries({ queryKey: taskKey(taskId) }) : undefined,
  ]);
}

/** 条件に合う件数だけ（`limit=1`）。「全 N 件のうち M 件」の N に使う */
export const fetchTaskTotal = (f: TaskFilters, signal?: AbortSignal) =>
  apiFetch<TaskListResponse>('/tasks', {
    query: { ...filtersToQuery(f), limit: 1, offset: 0 },
    signal,
  }).then((r) => r.total);
