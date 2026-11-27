import { useQuery } from '@tanstack/react-query';
import { messages } from '../../messages';
import { projectsQuery } from './api';
import { parseFilters, validProjectIds } from './filters';

export interface ContextFilters {
  projects: string[];
  archived: boolean;
  mine: boolean;
}

/**
 * コンテキストバー（プロジェクト・自分のタスク・アーカイブを含む）だけの絞り込み。ガント・ダッシュボードが使う。
 * `useTaskFilters` と同じく、URL の値を、参照できるプロジェクトとの積にして API へ送る（RV3-002）。
 * 一覧が取れるまでは `ready` が false。取れなかったときは条件を外して続け、`failed` で知らせる。
 */
export function useContextFilters(params: URLSearchParams): {
  filters: ContextFilters;
  ready: boolean;
  failed: string[];
  retry: () => void;
} {
  const raw = parseFilters(params);
  const needProjects = raw.projects.length > 0;
  // 条件にプロジェクトが無いときは購読もしない（コンテキストバーが一覧を取り終えたときに、画面全体を描き直さない。BUG-008）
  const projects = useQuery({ ...projectsQuery, enabled: needProjects, subscribed: needProjects });
  const ready = !needProjects || projects.isSuccess || projects.isError;
  const filters: ContextFilters = {
    projects: validProjectIds(raw.projects, projects.data?.items ?? [], raw.archived),
    archived: raw.archived,
    mine: raw.mine,
  };
  return {
    filters,
    ready,
    failed: needProjects && projects.isError ? [messages.tasks.filter.loadFailedProjects] : [],
    retry: () => void projects.refetch(),
  };
}
