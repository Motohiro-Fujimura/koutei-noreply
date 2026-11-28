import { AppDrawer } from '../components/AppDrawer';
import {
  Anchor,
  Button,
  Checkbox,
  Group,
  NativeSelect,
  Popover,
  Skeleton,
  Text,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, apiPath } from '../api/client';
import { isApiError, type ApiError } from '../api/problem';
import { useSession } from '../api/session';
import { ConflictDialog } from '../components/ConflictDialog';
import { LoadErrorCard } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import {
  fetchTaskPage,
  fetchTaskTotal,
  invalidateTaskViews,
  taskListKey,
  KANBAN,
} from '../features/tasks/api';
import { FilterLoadNotice } from '../features/tasks/FilterLoadNotice';
import { CsvExport } from '../features/tasks/CsvExport';
import { FilterBar } from '../features/tasks/FilterBar';
import {
  hasOwnFilters,
  rangeOrderError,
  SORT_KEYS,
  type Sort,
  type SortKey,
} from '../features/tasks/filters';
import {
  DueBadge,
  dueOf,
  isArchivedProject,
  StatusBadge,
  StatusMenu,
  useStatuses,
  UserName,
  Variance,
} from '../features/tasks/parts';
import { formatDate, formatHours } from '../features/tasks/rules';
import { canWriteTasks } from '../features/tasks/taskAccess';
import type { TaskListItem, TaskListResponse } from '../features/tasks/types';
import { useTaskFilters } from '../features/tasks/useTaskFilters';
import { useOpenTask, useViewParams } from '../features/tasks/viewContext';
import { useIsPhone } from '../hooks/useIsPhone';
import { describeApiError } from '../lib/apiMessage';
import { formatDateTime } from '../lib/datetime';
import { reflectViews } from '../features/sync/applySync';
import { isOwnWrite, recordOwnWrite } from '../features/sync/ownWrites';
import { findGone, mergeGone, type GoneRow } from '../features/sync/stickyRows';
import { useChangeHighlight } from '../features/sync/useChangeHighlight';
import { useSyncPoll } from '../features/sync/useSyncPoll';
import { messages } from '../messages';
import type { SettingStatus } from '../shared';

const m = messages.tasks.list;
const tm = messages.tasks;

type ColId =
  | 'category'
  | 'project'
  | 'status'
  | 'plannedEnd'
  | 'plannedHours'
  | 'plannedAssignee'
  | 'actualAssignee'
  | 'actualStart'
  | 'actualEnd'
  | 'actualHours'
  | 'variance'
  | 'process'
  | 'plannedStart'
  | 'progress'
  | 'updatedAt';

/** 固定列（No.・タスク）以外の列。順は Excel の A〜M の順＋新規の列（設計 7.6.3） */
const COLUMNS: { id: ColId; label: string; sort: SortKey; num?: boolean }[] = [
  { id: 'category', label: m.cols.category, sort: 'projectCategory' },
  { id: 'project', label: m.cols.project, sort: 'projectName' },
  { id: 'status', label: m.cols.status, sort: 'status' },
  { id: 'plannedEnd', label: m.cols.plannedEnd, sort: 'plannedEndDate' },
  { id: 'plannedHours', label: m.cols.plannedHours, sort: 'plannedHours', num: true },
  { id: 'plannedAssignee', label: m.cols.plannedAssignee, sort: 'plannedAssignee' },
  { id: 'actualAssignee', label: m.cols.actualAssignee, sort: 'actualAssignee' },
  { id: 'actualStart', label: m.cols.actualStart, sort: 'actualStartAt' },
  { id: 'actualEnd', label: m.cols.actualEnd, sort: 'actualEndAt' },
  { id: 'actualHours', label: m.cols.actualHours, sort: 'actualHours', num: true },
  { id: 'variance', label: m.cols.variance, sort: 'hoursVariance', num: true },
  { id: 'process', label: m.cols.process, sort: 'process' },
  { id: 'plannedStart', label: m.cols.plannedStart, sort: 'plannedStartDate' },
  { id: 'progress', label: m.cols.progress, sort: 'progress', num: true },
  { id: 'updatedAt', label: m.cols.updatedAt, sort: 'updatedAt' },
];

type ListData = InfiniteData<TaskListResponse, number>;

/** 表の1行の高さの見込み（仮想スクロール。実測で補正する）。設計 5.10 */
const ROW_HEIGHT = 37;
/** 末尾までこの行数に近づいたら続きを読む */
const LOAD_AHEAD = 30;
/** 枠の高さが測れない（0）ときの見込み。描く行がなくならないようにする（jsdom など） */
const FALLBACK_RECT = { width: 1024, height: 800 };

/** SCR-06 タスク一覧（DES-011・DES-117）。［CSV 出力］と注記（DES-017。#58）を含む（実装メモ W5-6）。 */
export function TaskListPage() {
  const { params, setParams } = useViewParams();
  // URL の値は、参照できるプロジェクト・今ある状態・UUID の形に整えてから API へ送る（RV3-002）
  const { filters, ready: filtersReady, failed, retry } = useTaskFilters();
  const phone = useIsPhone();
  const queryClient = useQueryClient();
  const { open, create } = useOpenTask();
  const { data: session } = useSession();
  const role = session?.user.role;
  const writable = canWriteTasks(role);
  const { statuses, colorOf } = useStatuses();

  const visibleCols = params.get('cols')?.split(',').filter(Boolean);
  const showCol = (id: ColId) => visibleCols === undefined || visibleCols.includes(id);

  const key = taskListKey(filters);
  const query = useInfiniteQuery({
    queryKey: key,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => fetchTaskPage(filters, pageParam, signal),
    getNextPageParam: (last) =>
      last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined,
    placeholderData: (prev) => prev,
    enabled: filtersReady && !rangeOrderError(filters.due),
  });
  const rangeInvalid = rangeOrderError(filters.due);

  // 絞り込み中は「全 N 件のうち M 件」の N（コンテキストバーの条件だけの件数）を別に取る
  const own = hasOwnFilters(filters);
  const allCount = useQuery({
    queryKey: ['tasks', 'count', filters.projects, filters.archived, filters.mine],
    queryFn: ({ signal }) =>
      fetchTaskTotal(
        { ...filters, plan: [], actual: [], status: [], due: null, sort: null },
        signal,
      ),
    enabled: own && filtersReady && !rangeInvalid,
  });

  const pages = query.data?.pages ?? [];
  const loaded = useMemo(() => {
    const seen = new Set<string>();
    return (query.data?.pages ?? [])
      .flatMap((p) => p.items)
      .filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
  }, [query.data]);

  // 他の利用者の変更で条件から外れた行は、利用者が操作するまで残して印を付ける（設計 7.6.5）。条件・並べ替えが変わったら消す
  const keyText = JSON.stringify(key);
  const [goneState, setGoneState] = useState<{ forKey: string; rows: GoneRow<TaskListItem>[] }>({
    forKey: '',
    rows: [],
  });
  const goneRows = useMemo(
    () => (goneState.forKey === keyText ? goneState.rows : []),
    [goneState, keyText],
  );
  const merged = useMemo(() => mergeGone(loaded, goneRows), [loaded, goneRows]);
  const items = merged.items;
  const goneReasons = merged.reasons;
  const itemsRef = useRef<TaskListItem[]>([]);
  const goneRef = useRef<GoneRow<TaskListItem>[]>([]);
  useEffect(() => {
    itemsRef.current = items;
    goneRef.current = goneRows;
  });
  const highlight = useChangeHighlight();

  // 変更確認（20秒。設計 5.3）：変わった行を強調し、条件から外れた行は残して印を付ける
  useSyncPoll({
    cursor: query.data?.pages[0]?.cursor,
    projectIds: filters.projects,
    reflect: async (changes) => {
      const prev = itemsRef.current;
      await reflectViews(queryClient);
      const data = queryClient.getQueryData<ListData>(key);
      const seenIds = new Set<string>();
      const next = (data?.pages ?? [])
        .flatMap((pg) => pg.items)
        .filter((i) => (seenIds.has(i.id) ? false : (seenIds.add(i.id), true)));
      const gone = changes.wholesale
        ? []
        : findGone(prev, next, new Set(changes.deletedTaskIds), goneRef.current).filter(
            (g) => !isOwnWrite(g.row.id, null),
          );
      setGoneState({ forKey: keyText, rows: gone });
      const visible = new Set(next.map((i) => i.id));
      const versions = new Map(next.map((i) => [i.id, i.version]));
      // 自分の書き込みの結果は強調・件数に数えない（RV4-002・003）
      const touched = changes.taskIds.filter(
        (id) => visible.has(id) && !isOwnWrite(id, versions.get(id) ?? null),
      );
      const count = changes.wholesale ? 0 : touched.length + gone.length;
      highlight.mark(touched, count, messages.sync.reflected);
    },
  });
  const total = pages[0]?.total ?? 0;
  const today = pages[0]?.today ?? '';
  const soonDays = pages[0]?.dueSoonDays ?? 3;
  const updating = query.isFetching && !query.isPending && !query.isFetchingNextPage;

  // 続きの読み込み（下へスクロールすると自動で）
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError } = query;
  useEffect(() => {
    const el = sentinel.current;
    // PC は仮想スクロールの末尾判定で読む（ページ末尾の目印は、表の枠に高さの上限があるため最初から見えてしまう。RV3-020）
    if (!phone || !el || !hasNextPage || typeof IntersectionObserver === 'undefined') {
      return undefined;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage && !isFetchNextPageError) {
        void fetchNextPage();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [phone, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  // 仮想スクロール：見えている行（と前後の余白）だけを描く（設計 5.10。RV3-013）
  const wrapRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- 仮想スクロールの部品の既知の制約（メモ化しない）
  const virt = useVirtualizer({
    count: items.length,
    getScrollElement: () => wrapRef.current,
    estimateSize: () => ROW_HEIGHT,
    // 測れない環境（高さ 0）では見込みの高さを使う。実際のブラウザでは実測の高さ
    measureElement: (el, entry) =>
      Math.round(entry?.borderBoxSize[0]?.blockSize ?? el.getBoundingClientRect().height) ||
      ROW_HEIGHT,
    overscan: 12,
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => cb(rect.height === 0 ? FALLBACK_RECT : rect)),
    getItemKey: (i) => items[i]?.id ?? i,
  });
  const vItems = virt.getVirtualItems();
  const lastVisible = vItems[vItems.length - 1]?.index ?? -1;
  // 表の中のスクロールで末尾に近づいたら、続きを読む（枠の高さが測れない環境では何もしない）
  useEffect(() => {
    if ((wrapRef.current?.clientHeight ?? 0) === 0) return;
    if (
      lastVisible >= items.length - 1 - LOAD_AHEAD &&
      hasNextPage &&
      !isFetchingNextPage &&
      !isFetchNextPageError
    ) {
      void fetchNextPage();
    }
  }, [
    lastVisible,
    items.length,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  ]);

  // ---- 並べ替え（1回で昇順・2回で降順・3回で既定。設計 5.10） ----
  const sort = filters.sort;
  const setSort = (next: Sort | null) => {
    const q = new URLSearchParams(params);
    if (next) q.set('sort', `${next.key}:${next.dir}`);
    else q.delete('sort');
    setParams(q);
  };
  const cycleSort = (k: SortKey) => {
    if (sort?.key !== k) setSort({ key: k, dir: 'asc' });
    else if (sort.dir === 'asc') setSort({ key: k, dir: 'desc' });
    else setSort(null);
  };

  // ---- 状態の変更（楽観的な更新。409 は元に戻してダイアログ） ----
  const [conflict, setConflict] = useState<{ error: ApiError; operation: string } | null>(null);
  // 状態の変更を送っている行（その間は同じ行の状態メニューを無効にする。古い版番号での自己競合を防ぐ。RV3-005）
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const patchRow = (id: string, patch: (row: TaskListItem) => TaskListItem) =>
    queryClient.setQueryData<ListData>(key, (prev) =>
      prev
        ? {
            ...prev,
            pages: prev.pages.map((p) => ({
              ...p,
              items: p.items.map((r) => (r.id === id ? patch(r) : r)),
            })),
          }
        : prev,
    );

  const changeStatus = async (row: TaskListItem, status: SettingStatus) => {
    if (status.id === row.status.id || busyIds.has(row.id)) return;
    const before = row;
    setBusyIds((s) => new Set(s).add(row.id));
    patchRow(row.id, (r) => ({
      ...r,
      status: { id: status.id, name: status.name, isDone: status.isDone },
      progress: status.isDone ? 100 : r.progress,
    }));
    try {
      const saved = await apiFetch<TaskListItem>(apiPath`/tasks/${row.id}`, {
        method: 'PATCH',
        body: { version: row.version, statusId: status.id },
      });
      recordOwnWrite(row.id, saved.version);
      patchRow(row.id, (r) => ({
        ...r,
        status: saved.status,
        progress: saved.progress,
        version: saved.version,
        updatedAt: saved.updatedAt,
        lastUpdatedBy: saved.lastUpdatedBy,
      }));
      void queryClient.invalidateQueries({ queryKey: KANBAN });
    } catch (e) {
      // 失敗した行だけを元に戻す（ほかの行の成功は巻き込まない）
      patchRow(row.id, () => before);
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
        setConflict({
          error: e,
          operation: tm.kanban.moveOp(row.name, before.status.name, status.name),
        });
      } else if (isApiError(e) && e.code === 'PROJECT_ARCHIVED') {
        notifications.show({ message: messages.common.archived.body, color: 'red' });
      } else {
        notifications.show({ message: describeApiError(e).message, color: 'red' });
      }
    } finally {
      setBusyIds((s) => {
        const next = new Set(s);
        next.delete(row.id);
        return next;
      });
    }
  };

  const reload = () => {
    setConflict(null);
    void invalidateTaskViews(queryClient);
  };

  // ---- 表示 ----
  /** 強調（他の利用者の変更。約2秒）と、条件から外れた行の印 */
  const rowClass = (base: string, id: string) =>
    [base, highlight.ids.has(id) ? 'row-changed' : '', goneReasons.has(id) ? 'row-gone' : '']
      .filter(Boolean)
      .join(' ');
  const goneMark = (id: string) => {
    const reason = goneReasons.get(id);
    if (!reason) return null;
    return (
      <span className="row-gone-mark">
        {reason === 'deleted' ? messages.sync.deletedRow : messages.sync.outOfFilter}
      </span>
    );
  };

  const createButton = writable ? (
    <Button
      onClick={() =>
        create({ projectId: filters.projects.length === 1 ? filters.projects[0] : undefined })
      }
    >
      {m.create}
    </Button>
  ) : null;

  const statusCell = (r: TaskListItem) => {
    if (!writable || isArchivedProject(r.project)) {
      return <StatusBadge status={r.status} color={colorOf(r.status.id)} />;
    }
    return (
      <StatusMenu
        taskName={r.name}
        current={r.status}
        statuses={statuses}
        disabled={busyIds.has(r.id)}
        onPick={(s) => void changeStatus(r, s)}
      />
    );
  };

  const cell = (id: ColId, r: TaskListItem, due: ReturnType<typeof dueOf>) => {
    switch (id) {
      case 'category':
        return r.project.category ? <bdi>{r.project.category.name}</bdi> : '—';
      case 'project':
        return <bdi>{r.project.name}</bdi>;
      case 'status':
        return statusCell(r);
      case 'plannedEnd':
        return (
          <>
            {formatDate(r.plannedEndDate)} <DueBadge due={due} />
          </>
        );
      case 'plannedHours':
        return formatHours(r.plannedHours);
      case 'plannedAssignee':
        return <UserName user={r.plannedAssignee} />;
      case 'actualAssignee':
        return <UserName user={r.actualAssignee} />;
      case 'actualStart':
        return r.actualStartAt ? formatDateTime(r.actualStartAt) : '—';
      case 'actualEnd':
        return r.actualEndAt ? formatDateTime(r.actualEndAt) : '—';
      case 'actualHours':
        return formatHours(r.actualHours);
      case 'variance':
        return <Variance value={r.hoursVariance} />;
      case 'process':
        return r.process ? <bdi>{r.process.name}</bdi> : '—';
      case 'plannedStart':
        return formatDate(r.plannedStartDate);
      case 'progress':
        return `${r.progress}%`;
      case 'updatedAt':
        return formatDateTime(r.updatedAt);
    }
  };

  const taskLink = (r: TaskListItem) => (
    <Anchor
      href={`/tasks/${r.id}`}
      aria-label={m.open(r.name)}
      onClick={(e) => {
        e.preventDefault();
        open(r.id);
      }}
    >
      <bdi>{r.name}</bdi>
    </Anchor>
  );

  const filterUi = (
    <>
      <FilterBar filters={filters} params={params} setParams={setParams} withStatus />
      <FilterLoadNotice failed={failed} onRetry={retry} />
    </>
  );

  const header = (
    <>
      <Group justify="space-between" align="flex-start" mb="md">
        <PageHeading title={m.title} />
        <Group gap="sm">
          <Button
            variant="default"
            onClick={() => {
              setGoneState({ forKey: '', rows: [] });
              void invalidateTaskViews(queryClient);
            }}
            loading={updating}
            loaderProps={{ size: 'xs' }}
          >
            {updating ? tm.refreshing : tm.refresh}
          </Button>
          {createButton}
        </Group>
      </Group>
      <CsvExport
        filters={filters}
        total={query.data ? total : null}
        disabled={!filtersReady || rangeInvalid}
      />
      {phone ? (
        <PhoneFilter
          count={
            (filters.plan.length ? 1 : 0) +
            (filters.actual.length ? 1 : 0) +
            (filters.status.length ? 1 : 0) +
            (filters.due ? 1 : 0)
          }
          sort={sort}
          setSort={setSort}
        >
          {filterUi}
        </PhoneFilter>
      ) : (
        filterUi
      )}
    </>
  );

  if (rangeInvalid && !query.data) {
    // 期間の指定が誤りのときは取得を始めない。骨組みを出し続けず、直せば出ることを案内する（RV3-014）
    return (
      <section data-scr="SCR-06">
        {header}
        <Text role="status" mt="md">
          {messages.tasks.filter.rangeHint}
        </Text>
      </section>
    );
  }
  if (query.isPending && !query.data) {
    return (
      <section data-scr="SCR-06">
        {header}
        <div role="status" aria-busy="true" aria-label={m.loading}>
          {Array.from({ length: 10 }, (_, i) => (
            <Skeleton key={i} height={36} mb={4} />
          ))}
        </div>
      </section>
    );
  }
  if (query.isError && !query.data) {
    return (
      <section data-scr="SCR-06">
        {header}
        <LoadErrorCard
          message={m.loadFailed}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      </section>
    );
  }

  const countText = m.counts(total, own ? (allCount.data ?? total) : total, own);

  return (
    <section data-scr="SCR-06">
      {header}
      <Group justify="space-between" mb="xs">
        <Text aria-live="polite" role="status">
          {countText}
        </Text>
        {!phone ? (
          <ColumnPicker
            visible={visibleCols}
            onChange={(next) => {
              const q = new URLSearchParams(params);
              if (next) q.set('cols', next.join(','));
              else q.delete('cols');
              setParams(q);
            }}
          />
        ) : null}
      </Group>

      <div className="visually-hidden" role="status" aria-live="polite">
        {highlight.announcement}
      </div>

      {items.length === 0 ? (
        <Text role="status" mt="md">
          {own ? m.emptyFiltered : role === 'viewer' ? m.emptyNoAccess : m.empty}
        </Text>
      ) : phone ? (
        <ul className="task-cards" aria-label={m.tableLabel}>
          {items.map((r) => {
            const due = dueOf(r.plannedEndDate, today, soonDays, r.status.isDone);
            return (
              <li key={r.id} className={rowClass('task-card-row', r.id)}>
                <Text fw={700}>
                  {taskLink(r)}
                  {goneMark(r.id)}
                </Text>
                <Text size="sm">
                  <bdi>{r.project.name}</bdi>
                  {r.project.category ? <bdi>（{r.project.category.name}）</bdi> : null}
                </Text>
                <Group gap="xs" align="center">
                  {statusCell(r)}
                  <DueBadge due={due} />
                </Group>
                <Text size="sm">
                  {m.card.plannedEnd} {formatDate(r.plannedEndDate)} / {m.card.assignee}{' '}
                  <UserName user={r.plannedAssignee} />
                </Text>
                <Text size="sm">
                  {m.card.plannedHours} {formatHours(r.plannedHours)} / {m.card.actualHours}{' '}
                  {formatHours(r.actualHours)} <Variance value={r.hoursVariance} />
                </Text>
              </li>
            );
          })}
        </ul>
      ) : (
        <div ref={wrapRef} className={`task-table-wrap${updating ? ' updating' : ''}`}>
          <table
            className="task-table"
            aria-label={m.tableLabel}
            aria-busy={updating}
            aria-rowcount={total + 1}
          >
            <thead>
              <tr>
                <th scope="col" className="col-no">
                  {m.cols.no}
                </th>
                <th scope="col" className="col-name" aria-sort={ariaSort(sort, 'name')}>
                  <SortButton
                    label={m.cols.name}
                    active={sort?.key === 'name' ? sort.dir : null}
                    onClick={() => cycleSort('name')}
                  />
                </th>
                {COLUMNS.filter((c) => showCol(c.id)).map((c) => (
                  <th
                    key={c.id}
                    scope="col"
                    aria-sort={ariaSort(sort, c.sort)}
                    className={c.num ? 'num' : undefined}
                  >
                    <SortButton
                      label={c.label}
                      active={sort?.key === c.sort ? sort.dir : null}
                      onClick={() => cycleSort(c.sort)}
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {vItems.length > 0 && (vItems[0]?.start ?? 0) > 0 ? (
                <tr aria-hidden="true">
                  <td colSpan={99} style={spacer(vItems[0]?.start ?? 0)} />
                </tr>
              ) : null}
              {vItems.map((vi) => {
                const r = items[vi.index];
                if (!r) return null;
                const i = vi.index;
                const due = dueOf(r.plannedEndDate, today, soonDays, r.status.isDone);
                const cls = rowClass(
                  due ? (due.kind === 'overdue' ? 'row-overdue' : 'row-soon') : '',
                  r.id,
                );
                return (
                  <tr
                    key={r.id}
                    ref={virt.measureElement}
                    data-index={i}
                    aria-rowindex={i + 2}
                    aria-busy={busyIds.has(r.id) || undefined}
                    className={busyIds.has(r.id) ? `${cls} row-updating` : cls}
                    // 行全体のクリックも詳細を開く。キーボードでは主リンク（タスク名）を使う（設計 5.10）
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('a,button,[role="menuitem"]')) return;
                      open(r.id);
                    }}
                  >
                    <td className="col-no num">{items.length ? (r.no ?? i + 1) : ''}</td>
                    <td className="col-name">
                      {taskLink(r)}
                      {goneMark(r.id)}
                    </td>
                    {COLUMNS.filter((c) => showCol(c.id)).map((c) => (
                      <td key={c.id} className={c.num ? 'num' : undefined}>
                        {cell(c.id, r, due)}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {vItems.length > 0 ? (
                <tr aria-hidden="true">
                  <td
                    colSpan={99}
                    style={spacer(virt.getTotalSize() - (vItems[vItems.length - 1]?.end ?? 0))}
                  />
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}

      <div ref={sentinel} />
      {items.length > 0 ? (
        <Group mt="sm" gap="sm" align="center">
          <Text size="sm">{m.footer(items.length, total)}</Text>
          {isFetchingNextPage ? <Text size="sm">{m.loadingMore}</Text> : null}
          {isFetchNextPageError ? (
            <>
              <Text size="sm" role="alert">
                {m.moreFailed}
              </Text>
              <Button size="compact-sm" variant="default" onClick={() => void fetchNextPage()}>
                {m.retry}
              </Button>
            </>
          ) : hasNextPage && !isFetchingNextPage ? (
            <Button size="compact-sm" variant="default" onClick={() => void fetchNextPage()}>
              {m.loadMore}
            </Button>
          ) : null}
        </Group>
      ) : null}

      {conflict ? (
        <ConflictDialog
          conflict={conflict.error.conflict}
          what={tm.conflict.what}
          operation={conflict.operation}
          onReload={reload}
          onClose={() => setConflict(null)}
        />
      ) : null}
    </section>
  );
}

/** 仮想スクロールの上下の余白の行（高さだけを持つ） */
const spacer = (height: number): React.CSSProperties => ({
  height,
  padding: 0,
  border: 0,
});

function ariaSort(sort: Sort | null, key: SortKey): 'ascending' | 'descending' | 'none' {
  if (sort?.key !== key) return 'none';
  return sort.dir === 'asc' ? 'ascending' : 'descending';
}

function SortButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: 'asc' | 'desc' | null;
  onClick: () => void;
}) {
  return (
    <Button
      variant="subtle"
      size="compact-sm"
      color="dark"
      aria-label={m.sortBy(label)}
      onClick={onClick}
    >
      {label}
      <span aria-hidden="true">{active === 'asc' ? ' ▲' : active === 'desc' ? ' ▼' : ''}</span>
    </Button>
  );
}

/** 列の表示（固定列以外を隠せる。URL の cols に持つ。ブラウザには保存しない） */
function ColumnPicker({
  visible,
  onChange,
}: {
  visible: string[] | undefined;
  onChange: (next: string[] | null) => void;
}) {
  const all = COLUMNS.map((c) => c.id);
  const value = visible ?? all;
  return (
    <Popover position="bottom-end" withinPortal trapFocus>
      <Popover.Target>
        <Button variant="default" size="compact-sm" aria-haspopup="dialog">
          {m.columnPicker} ⚙
        </Button>
      </Popover.Target>
      <Popover.Dropdown aria-label={m.columnPicker}>
        <Checkbox.Group
          value={value}
          onChange={(v) => onChange(v.length === all.length ? null : v)}
        >
          <ul className="plain-list">
            {COLUMNS.map((c) => (
              <li key={c.id}>
                <Checkbox value={c.id} label={c.label} />
              </li>
            ))}
          </ul>
        </Checkbox.Group>
      </Popover.Dropdown>
    </Popover>
  );
}

function PhoneFilter({
  count,
  sort,
  setSort,
  children,
}: {
  count: number;
  sort: Sort | null;
  setSort: (s: Sort | null) => void;
  children: React.ReactNode;
}) {
  const [opened, setOpened] = useState(false);
  const labels: Record<SortKey, string> = {
    no: m.cols.no,
    projectCategory: m.cols.category,
    projectName: m.cols.project,
    process: m.cols.process,
    name: m.cols.name,
    status: m.cols.status,
    plannedStartDate: m.cols.plannedStart,
    plannedEndDate: m.cols.plannedEnd,
    plannedHours: m.cols.plannedHours,
    plannedAssignee: m.cols.plannedAssignee,
    actualAssignee: m.cols.actualAssignee,
    actualStartAt: m.cols.actualStart,
    actualEndAt: m.cols.actualEnd,
    actualHours: m.cols.actualHours,
    hoursVariance: m.cols.variance,
    progress: m.cols.progress,
    updatedAt: m.cols.updatedAt,
  };
  return (
    <Group mb="sm" align="flex-end">
      <Button variant="default" size="md" onClick={() => setOpened(true)}>
        {messages.tasks.filter.label}
        {count > 0 ? `(${count})` : ''}
      </Button>
      <NativeSelect
        label={m.sortLabel}
        value={sort ? `${sort.key}:${sort.dir}` : ''}
        data={[
          { value: '', label: m.cols.no },
          ...SORT_KEYS.filter((k) => k !== 'no').flatMap((k) => [
            { value: `${k}:asc`, label: `${labels[k]} ${m.sortDir.asc}` },
            { value: `${k}:desc`, label: `${labels[k]} ${m.sortDir.desc}` },
          ]),
        ]}
        onChange={(e) => {
          const [k, d] = e.currentTarget.value.split(':');
          setSort(k && (d === 'asc' || d === 'desc') ? { key: k as SortKey, dir: d } : null);
        }}
      />
      <AppDrawer
        opened={opened}
        onClose={() => setOpened(false)}
        position="bottom"
        title={messages.tasks.filter.label}
      >
        {children}
      </AppDrawer>
    </Group>
  );
}
