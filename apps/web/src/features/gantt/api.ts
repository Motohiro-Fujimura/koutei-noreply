import { apiFetch } from '../../api/client';
import { filtersToQuery, type TaskFilters } from '../tasks/filters';
import type { GanttResponse } from './types';

type ContextFilters = Pick<TaskFilters, 'projects' | 'archived' | 'mine'>;

/** コンテキストバーの条件だけ（API 4.5 #42：担当者・期限の絞り込みは付けない。設計 7.8.6） */
export const ganttQuery = (f: ContextFilters) =>
  filtersToQuery({
    projects: f.projects,
    archived: f.archived,
    mine: f.mine,
    plan: [],
    actual: [],
    status: [],
    due: null,
    sort: null,
  });

/** ガントのキャッシュのキー。`['tasks', …]` の下に置き、書き込み・変更確認の取り直しの対象にする */
export const ganttKey = (f: ContextFilters) => ['tasks', 'gantt', ganttQuery(f)] as const;

export const fetchGantt = (f: ContextFilters, signal?: AbortSignal) =>
  apiFetch<GanttResponse>('/views/gantt', { query: ganttQuery(f), signal });
