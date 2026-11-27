import { useQuery } from '@tanstack/react-query';
import { messages } from '../../messages';
import { settingsQuery } from '../settings/api';
import { projectsQuery } from './api';
import { parseFilters, sanitizeFilters, type TaskFilters } from './filters';
import { useViewParams } from './viewContext';

/**
 * 一覧・かんばんが API へ送る絞り込み（RV3-002）。URL の値をそのまま送らず、参照できるプロジェクト（#19）・
 * 今ある状態・UUID の形との積にする。URL の値の検査に必要な一覧が取れるまでは `ready` が false（取得を待つ）。
 * 一覧が取れなかったとき（エラー）は、その条件を外して続ける。
 */
export function useTaskFilters(): {
  filters: TaskFilters;
  ready: boolean;
  /** 取れなかった一覧（URL の条件を外して表示している）と、取り直す関数 */
  failed: string[];
  retry: () => void;
} {
  const { params } = useViewParams();
  const raw = parseFilters(params);
  const needProjects = raw.projects.length > 0;
  const needStatuses = raw.status.length > 0;
  // 使わない一覧には購読もしない（subscribed）。別の部品が取り終えたときに、画面全体（かんばん 500 枚など）が
  // 描き直されるのを避ける（BUG-008）。URL に条件が入れば購読して取得を待つ
  const projects = useQuery({ ...projectsQuery, enabled: needProjects, subscribed: needProjects });
  const settings = useQuery({ ...settingsQuery, enabled: needStatuses, subscribed: needStatuses });
  const settled = (q: { isSuccess: boolean; isError: boolean }) => q.isSuccess || q.isError;
  const ready = (!needProjects || settled(projects)) && (!needStatuses || settled(settings));
  const filters = sanitizeFilters(raw, {
    projects: projects.data?.items ?? [],
    statusIds: new Set((settings.data?.statuses ?? []).map((s) => s.id)),
  });
  const failed = [
    ...(needProjects && projects.isError ? [messages.tasks.filter.loadFailedProjects] : []),
    ...(needStatuses && settings.isError ? [messages.tasks.filter.loadFailedStatuses] : []),
  ];
  const retry = () => {
    if (projects.isError) void projects.refetch();
    if (settings.isError) void settings.refetch();
  };
  return { filters, ready, failed, retry };
}
