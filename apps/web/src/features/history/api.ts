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
