import { apiFetch } from '../../api/client';
import type { ContextFilters } from '../tasks/useContextFilters';
import type { DashboardResponse } from './types';

/**
 * ダッシュボードの取得の条件。API 4.5 #43 は `projectId`（繰り返し可）と `mine` だけを受け付け、
 * `includeArchived` などを送ると 400 になる（アーカイブ中は常に除く）。
 */
export const dashboardQuery = (f: ContextFilters) => ({
  projectId: f.projects.length ? f.projects : undefined,
  mine: f.mine ? true : undefined,
});

export const dashboardKey = (f: ContextFilters) =>
  ['tasks', 'dashboard', dashboardQuery(f)] as const;

export const fetchDashboard = (f: ContextFilters, signal?: AbortSignal) =>
  apiFetch<DashboardResponse>('/views/dashboard', { query: dashboardQuery(f), signal });
