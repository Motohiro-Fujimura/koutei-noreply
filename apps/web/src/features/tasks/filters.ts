/**
 * 絞り込み・並べ替えの状態と URL の対応（設計 5.9・7.6.4）。ブラウザには保存しない。
 * project・archived・me はコンテキストバー（5.1）、他は一覧・かんばん固有。
 */
import type { QueryValue } from '../../api/client';
import { isUuid, type ProjectListItem } from '../../shared';

export const SORT_KEYS = [
  'no',
  'projectCategory',
  'projectName',
  'process',
  'name',
  'status',
  'plannedStartDate',
  'plannedEndDate',
  'plannedHours',
  'plannedAssignee',
  'actualAssignee',
  'actualStartAt',
  'actualEndAt',
  'actualHours',
  'hoursVariance',
  'progress',
  'updatedAt',
] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export interface Sort {
  key: SortKey;
  dir: 'asc' | 'desc';
}

export type DueFilter = 'overdue' | 'soon' | { from: string; to: string };

export interface TaskFilters {
  projects: string[];
  archived: boolean;
  mine: boolean;
  /** 予定担当者・実担当者（複数。値 `none` は「（未設定）」。設計 5.9・7.6.4） */
  plan: string[];
  actual: string[];
  status: string[];
  due: DueFilter | null;
  sort: Sort | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseSort(raw: string | null): Sort | null {
  if (!raw) return null;
  const [key, dir] = raw.split(':');
  if ((SORT_KEYS as readonly string[]).includes(key ?? '') && (dir === 'asc' || dir === 'desc')) {
    return { key: key as SortKey, dir };
  }
  return null;
}

export function parseDue(raw: string | null): DueFilter | null {
  if (raw === 'overdue' || raw === 'soon') return raw;
  const m = /^range:(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/.exec(raw ?? '');
  if (m) return { from: m[1] ?? '', to: m[2] ?? '' };
  return null;
}

export function dueToParam(due: DueFilter | null): string | null {
  if (due === null) return null;
  if (typeof due === 'string') return due;
  return `range:${due.from}..${due.to}`;
}

const list = (raw: string | null) => (raw ? raw.split(',').filter(Boolean) : []);

export function parseFilters(params: URLSearchParams): TaskFilters {
  return {
    projects: list(params.get('project')),
    archived: params.get('archived') === '1',
    mine: params.get('me') === '1',
    plan: list(params.get('plan')),
    actual: list(params.get('actual')),
    status: list(params.get('status')),
    due: parseDue(params.get('due')),
    sort: parseSort(params.get('sort')),
  };
}

/** 期間指定の誤り（開始が終了より後）。 */
export function rangeOrderError(due: DueFilter | null): boolean {
  return (
    typeof due === 'object' &&
    due !== null &&
    DATE.test(due.from) &&
    DATE.test(due.to) &&
    due.from > due.to
  );
}

/** API のクエリ（4.5）。かんばんは status・sort を使わない */
export function filtersToQuery(
  f: TaskFilters,
  opts: { kanban?: boolean } = {},
): Record<string, QueryValue | readonly QueryValue[]> {
  const q: Record<string, QueryValue | readonly QueryValue[]> = {
    projectId: f.projects.length ? f.projects : undefined,
    includeArchived: f.archived ? true : undefined,
    mine: f.mine ? true : undefined,
    plannedAssigneeId: f.plan.length ? f.plan : undefined,
    actualAssigneeId: f.actual.length ? f.actual : undefined,
  };
  if (!opts.kanban) q['statusId'] = f.status.length ? f.status : undefined;
  if (typeof f.due === 'string') q['due'] = f.due;
  else if (f.due && !rangeOrderError(f.due)) {
    q['plannedEndFrom'] = f.due.from || undefined;
    q['plannedEndTo'] = f.due.to || undefined;
  }
  if (!opts.kanban && f.sort) q['sort'] = `${f.sort.key}:${f.sort.dir}`;
  return q;
}

/** 一覧・かんばん固有の絞り込みが1つでもあるか（コンテキストバーの項目は除く） */
export function hasOwnFilters(f: TaskFilters): boolean {
  return f.plan.length > 0 || f.actual.length > 0 || f.status.length > 0 || f.due !== null;
}

/** 日付の形（YYYY-MM-DD）か */
export const isDateText = (s: string) => DATE.test(s);

// ---- URL の値を API へ送る前に整える（RV3-002。設計 5.9「参照できないプロジェクトが URL にあっても無視する」） ----

/** API の上限（4.5）：プロジェクト・担当者 50、状態 10 */
export const MAX_PROJECTS = 50;
export const MAX_ASSIGNEES = 50;
export const MAX_STATUSES = 10;
/** 担当者の絞り込みで「（未設定）」を表す値 */
export const NONE = 'none';

const unique = (xs: readonly string[]) => [...new Set(xs)];
const uuidsOf = (xs: readonly string[], allowNone: boolean, max: number) =>
  unique(xs.filter((x) => isUuid(x) || (allowNone && x === NONE))).slice(0, max);

/**
 * URL の `project` のうち、利用者が参照できるものだけ（アーカイブ中は「アーカイブを含む」か、選択済みのとき）。
 * コンテキストバーの `ProjectPicker` と一覧・かんばんの取得が同じ関数を使う。上限は 50。
 */
export function validProjectIds(
  selected: readonly string[],
  projects: readonly Pick<ProjectListItem, 'id' | 'isArchived'>[],
  archived: boolean,
): string[] {
  const visible = new Set(
    projects.filter((p) => archived || !p.isArchived || selected.includes(p.id)).map((p) => p.id),
  );
  return unique(selected.filter((id) => visible.has(id))).slice(0, MAX_PROJECTS);
}

/**
 * API へ送る絞り込み。`project` は参照できるものだけ、`plan`・`actual`・`status` は UUID の形だけ
 * （担当者は `none` も可）。`status` は今ある状態との積。件数は API の上限で切る。
 */
export function sanitizeFilters(
  f: TaskFilters,
  known: {
    projects: readonly Pick<ProjectListItem, 'id' | 'isArchived'>[];
    statusIds: ReadonlySet<string>;
  },
): TaskFilters {
  return {
    ...f,
    projects: validProjectIds(f.projects, known.projects, f.archived),
    plan: uuidsOf(f.plan, true, MAX_ASSIGNEES),
    actual: uuidsOf(f.actual, true, MAX_ASSIGNEES),
    status: uuidsOf(f.status, false, MAX_STATUSES).filter((id) => known.statusIds.has(id)),
  };
}
