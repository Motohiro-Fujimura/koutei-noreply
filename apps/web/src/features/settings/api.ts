import type { QueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../api/client';
import type { SettingsResponse } from '../../shared';
import type { ServerItem } from './ListTab';

export const SETTINGS_KEY = ['settings'] as const;

/** GET /settings（API 4.7 #44）。状態・区分・期限間近日数。全員が読める（件数は管理者だけ）。 */
export const settingsQuery = {
  queryKey: SETTINGS_KEY,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch<SettingsResponse>('/settings', { signal }),
} as const;

/** キャッシュを使わずに最新の設定を取り、キャッシュも更新する（保存の後・競合の後） */
export function fetchSettings(client: QueryClient): Promise<SettingsResponse> {
  return client.fetchQuery({ ...settingsQuery, staleTime: 0 });
}

/** 画面の一覧（状態・区分）の形にそろえる。並びは `sortOrder` の順。 */
export function pickItems(kind: 'status' | 'category', s: SettingsResponse): ServerItem[] {
  if (kind === 'status') {
    return [...s.statuses]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((x) => ({
        id: x.id,
        name: x.name,
        version: x.version,
        isDone: x.isDone,
        count: x.taskCount,
      }));
  }
  return [...s.categories]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((x) => ({ id: x.id, name: x.name, version: x.version, count: x.projectCount }));
}
