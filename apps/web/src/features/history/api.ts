import { apiFetch, apiPath } from '../../api/client';
import type { HistoryPage } from './types';

/** タスクの変更履歴（API #39）：50件ずつ（設計 7.9.5。既定の件数と同じ） */
export const HISTORY_PAGE = 50;

/** `['task', id, …]` の下に置く。変更確認（`GET /sync`）でそのタスクが変わったとき、一緒に取り直される */
export const taskHistoryKey = (taskId: string) => ['task', taskId, 'history'] as const;

export const fetchTaskHistory = (taskId: string, offset: number, signal?: AbortSignal) =>
  apiFetch<HistoryPage>(apiPath`/tasks/${taskId}/history`, {
    query: { limit: HISTORY_PAGE, offset },
    signal,
  });

/** プロジェクトの変更履歴（API #40。管理者だけ）：100件ずつ（設計 7.12） */
export const PROJECT_HISTORY_PAGE = 100;

export interface ProjectHistoryFilter {
  from: string;
  to: string;
  operation: string;
  /** 操作者（利用者 ID。空は指定なし） */
  actorId: string;
}

export const projectHistoryKey = (projectId: string, f: ProjectHistoryFilter) =>
  ['project', projectId, 'history', f] as const;

export const fetchProjectHistory = (
  projectId: string,
  f: ProjectHistoryFilter,
  offset: number,
  signal?: AbortSignal,
) =>
  apiFetch<HistoryPage>(apiPath`/projects/${projectId}/history`, {
    query: {
      limit: PROJECT_HISTORY_PAGE,
      offset,
      from: f.from || undefined,
      to: f.to || undefined,
      operation: f.operation || undefined,
      actorId: f.actorId || undefined,
    },
    signal,
  });
