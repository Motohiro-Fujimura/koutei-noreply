import { AppDrawer } from '../components/AppDrawer';
import { Button, Checkbox, Group, Skeleton, Text } from '@mantine/core';
import type { IApi } from '@svar-ui/react-gantt';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { apiFetch, apiPath } from '../api/client';
import { isApiError, type ApiError } from '../api/problem';
import { useSession } from '../api/session';
import { ConflictDialog } from '../components/ConflictDialog';
import { LoadErrorCard } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { fetchGantt, ganttKey } from '../features/gantt/api';
import { GanttView, scrollToToday, type SaveResult, type Scale } from '../features/gantt/GanttView';
import {
  barKind,
  fmtMD,
  formatDate,
  parseDate,
  rangeLabel,
  sortUndated,
} from '../features/gantt/mapping';
import type { GanttItem, GanttResponse } from '../features/gantt/types';
import { reflectViews } from '../features/sync/applySync';
import { isOwnWrite, recordOwnWrite } from '../features/sync/ownWrites';
import { useChangeHighlight } from '../features/sync/useChangeHighlight';
import { useSyncPoll } from '../features/sync/useSyncPoll';
import { projectsQuery } from '../features/tasks/api';
import { FilterLoadNotice } from '../features/tasks/FilterLoadNotice';
import { StatusBadge, useStatuses, UserName } from '../features/tasks/parts';
import { canWriteTasks } from '../features/tasks/taskAccess';
import { useContextFilters } from '../features/tasks/useContextFilters';
import { useOpenTask, useViewParams } from '../features/tasks/viewContext';
import { useIsPhone } from '../hooks/useIsPhone';
import { describeApiError } from '../lib/apiMessage';
import { messages } from '../messages';

const m = messages.gantt;
const sm = messages.sync;

const SCALES: Scale[] = ['day', 'week', 'month'];

/** URL の `scale`（既定：PC は日、スマートフォンは週。設計 7.8.7） */
function scaleOf(params: URLSearchParams, phone: boolean): Scale {
  const v = params.get('scale');
  return v === 'day' || v === 'week' || v === 'month' ? v : phone ? 'week' : 'day';
}

/**
 * SCR-08 ガントチャート（DES-013・DES-121。部品は SVAR React Gantt 2.8.2。ADR-008）。
 * PC：左にタスクの表、右に日程。管理者・担当者は棒をドラッグ・キーボードで動かせる（日程の保存は PATCH #36）。
 * スマートフォン：日程だけを出し、閲覧のみ。棒をタップすると要約のシート（7.8.7）。
 */
export function GanttPage() {
  const { params, setParams } = useViewParams();
  const phone = useIsPhone();
  const queryClient = useQueryClient();
  const { open } = useOpenTask();
  const { data: session } = useSession();
  const writableRole = canWriteTasks(session?.user.role);
  const { filters, ready, failed, retry } = useContextFilters(params);
  const { colorOf } = useStatuses();
  const projects = useQuery(projectsQuery);

  const scale = scaleOf(params, phone);
  const hideDone = params.get('hideDone') === '1';
  const key = ganttKey(filters);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchGantt(filters, signal),
    placeholderData: (prev) => prev,
    enabled: ready,
  });
  const data = query.data;

  const archivedIds = useMemo(
    () => new Set((projects.data?.items ?? []).filter((p) => p.isArchived).map((p) => p.id)),
    [projects.data],
  );
  const isArchived = useCallback((id: string) => archivedIds.has(id), [archivedIds]);
  const anyArchived = (data?.items ?? []).some((i) => archivedIds.has(i.projectId));

  const [apiRef, setApiRef] = useState<IApi | null>(null);
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState<{ error: ApiError; operation: string } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const highlight = useChangeHighlight();
  const itemsRef = useRef<readonly GanttItem[]>([]);
  useEffect(() => {
    itemsRef.current = data?.items ?? [];
  });

  const tagOf = useCallback((id: string) => colorOf(id).tag, [colorOf]);

  // ---- 変更確認（20秒。ドラッグ中は反映を保留。設計 5.3・7.7.5） ----
  useSyncPoll({
    cursor: data?.cursor,
    projectIds: filters.projects,
    hold: dragging,
    enabled: !conflict,
    reflect: async (changes) => {
      const before = new Set(itemsRef.current.map((i) => i.id));
      await reflectViews(queryClient);
      const after = queryClient.getQueryData<GanttResponse>(key)?.items ?? [];
      const visible = new Set(after.map((i) => i.id));
      const versions = new Map(after.map((i) => [i.id, i.version]));
      // 自分の保存の結果は強調・件数に数えない（RV4-002・003）
      const touched = [
        ...changes.taskIds.filter(
          (id) => visible.has(id) && !isOwnWrite(id, versions.get(id) ?? null),
        ),
        ...changes.deletedTaskIds.filter(
          (id) => before.has(id) && !visible.has(id) && !isOwnWrite(id, null),
        ),
      ];
      highlight.mark(
        touched.filter((id) => visible.has(id)),
        changes.wholesale ? 0 : touched.length,
        sm.reflected,
      );
    },
  });

  // ---- 日程の保存（棒の操作。PATCH #36。409 は棒を戻してダイアログ。設計 7.8.5・5.4） ----
  const save = useCallback(
    async (id: string, start: Date | null, end: Date): Promise<SaveResult> => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (!item) return { ok: false };
      const body: Record<string, unknown> = {
        version: item.version,
        plannedEndDate: formatDate(end),
      };
      if (start) body['plannedStartDate'] = formatDate(start);
      try {
        const saved = await apiFetch<{ version: number }>(apiPath`/tasks/${id}`, {
          method: 'PATCH',
          body,
        });
        recordOwnWrite(id, saved.version);
        // 版番号と日付を置き換える（続けて動かしたときの自己競合を防ぐ）。取り直しはしない（棒を作り直さない）
        queryClient.setQueryData<GanttResponse>(key, (prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((i) =>
                  i.id === id
                    ? {
                        ...i,
                        version: saved.version,
                        plannedEndDate: formatDate(end),
                        plannedStartDate: start ? formatDate(start) : i.plannedStartDate,
                      }
                    : i,
                ),
              }
            : prev,
        );
        for (const k of ['list', 'kanban', 'dashboard', 'count']) {
          void queryClient.invalidateQueries({ queryKey: ['tasks', k] });
        }
        void queryClient.invalidateQueries({ queryKey: ['task', id] });
        return { ok: true };
      } catch (e) {
        if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
          if (e.conflict?.deleted) {
            void queryClient.invalidateQueries({ queryKey: ['tasks'] });
            return { ok: false, message: m.save.deleted };
          }
          const range = start ? rangeLabel(start, end) : fmtMD(end);
          setConflict({ error: e, operation: m.save.conflictOp(range) });
          return { ok: false, message: '' };
        }
        if (isApiError(e) && e.code === 'PROJECT_ARCHIVED') {
          void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey });
          return { ok: false, message: m.save.archived };
        }
        if (isApiError(e) && e.status === 403) return { ok: false, message: m.save.forbidden };
        return { ok: false, message: `${m.save.failed} ${describeApiError(e).message}` };
      }
    },
    [queryClient, key],
  );

  const reload = () => {
    setConflict(null);
    void queryClient.invalidateQueries({ queryKey: ['tasks'] });
  };

  const setParam = (k: string, v: string | null) => {
    const q = new URLSearchParams(params);
    if (v === null) q.delete(k);
    else q.set(k, v);
    setParams(q);
  };

  const onPick = useCallback(
    (id: string) => {
      if (phone) setPicked(id);
      else open(id);
    },
    [phone, open],
  );

  // ---- 表示 ----
  const header = (
    <>
      <Group justify="space-between" align="flex-start" mb="md">
        <PageHeading title={m.title} />
        <Group gap="md" align="center">
          <fieldset className="gantt-scale">
            <legend>{m.scale.label}</legend>
            {SCALES.map((s) => (
              <label key={s}>
                <input
                  type="radio"
                  name="gantt-scale"
                  checked={scale === s}
                  onChange={() => setParam('scale', s)}
                />{' '}
                {m.scale[s]}
              </label>
            ))}
          </fieldset>
          <Button
            variant="default"
            size="compact-md"
            onClick={() => {
              if (apiRef && data) scrollToToday(apiRef, data.today);
            }}
            disabled={!apiRef || !data}
          >
            {m.today}
          </Button>
          <Checkbox
            label={m.hideDone}
            checked={hideDone}
            onChange={(e) => setParam('hideDone', e.currentTarget.checked ? '1' : null)}
          />
        </Group>
      </Group>
      <FilterLoadNotice failed={failed} onRetry={retry} />
      {anyArchived ? (
        <Text role="status" fw={700} mb="xs">
          <span aria-hidden="true">⚠ </span>
          {m.archivedBand}
        </Text>
      ) : null}
      {phone ? (
        <Text size="sm" mb="xs">
          {m.readOnlyPhone}
        </Text>
      ) : null}
      <div role="status" aria-live="polite" className="visually-hidden">
        {notice}
        {highlight.announcement}
      </div>
    </>
  );

  if (query.isPending && !data) {
    return (
      <section data-scr="SCR-08">
        {header}
        <div role="status" aria-busy="true" aria-label={m.loading}>
          {Array.from({ length: 10 }, (_, i) => (
            <Skeleton key={i} height={28} mb={4} />
          ))}
        </div>
      </section>
    );
  }
  if (query.isError && !data) {
    return (
      <section data-scr="SCR-08">
        {header}
        <LoadErrorCard
          message={m.loadFailed}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      </section>
    );
  }
  if (!data) return <section data-scr="SCR-08">{header}</section>;

  return (
    <GanttBody
      header={header}
      data={data}
      scale={scale}
      hideDone={hideDone}
      phone={phone}
      readonly={!writableRole || phone}
      tagOf={tagOf}
      isArchived={isArchived}
      save={save}
      onPick={onPick}
      onOpen={open}
      onApi={setApiRef}
      onNotice={setNotice}
      onDragging={setDragging}
      highlighted={highlight.ids}
      picked={picked}
      closePicked={() => setPicked(null)}
      conflict={
        conflict ? (
          <ConflictDialog
            conflict={conflict.error.conflict}
            what={m.save.conflictWhat}
            operation={conflict.operation}
            onReload={reload}
            onClose={() => setConflict(null)}
          />
        ) : null
      }
    />
  );
}

interface GanttBodyProps {
  header: ReactNode;
  data: GanttResponse;
  scale: Scale;
  hideDone: boolean;
  phone: boolean;
  readonly: boolean;
  tagOf: (id: string) => string;
  isArchived: (projectId: string) => boolean;
  save: (id: string, start: Date | null, end: Date) => Promise<SaveResult>;
  onPick: (id: string) => void;
  onOpen: (id: string) => void;
  onApi: (api: IApi) => void;
  onNotice: (m: string) => void;
  onDragging: (d: boolean) => void;
  highlighted: ReadonlySet<string>;
  picked: string | null;
  closePicked: () => void;
  conflict: ReactNode;
}

function GanttBody(p: GanttBodyProps) {
  const { data, hideDone, phone } = p;
  const { colorOf } = useStatuses();
  const undated = useMemo(
    () =>
      sortUndated(
        data.items.filter((i) => i.plannedEndDate === null && !(hideDone && i.status.isDone)),
        [...new Set(data.items.map((i) => i.projectId))].map((id) => ({ id })),
        data.processes,
      ),
    [data.items, data.processes, hideDone],
  );
  const datedCount = data.items.filter(
    (i) => i.plannedEndDate !== null && !(hideDone && i.status.isDone),
  ).length;
  const pickedItem = p.picked ? data.items.find((i) => i.id === p.picked) : undefined;

  return (
    <section data-scr="SCR-08">
      {p.header}
      {data.items.length === 0 ? (
        <Text role="status" mt="md">
          {m.empty}
        </Text>
      ) : (
        <>
          {datedCount === 0 ? (
            <Text role="status" mb="sm">
              {m.emptyDated}
            </Text>
          ) : null}
          <div id="gantt-host" className="gantt-host" aria-label={m.chartLabel} role="region">
            <GanttView
              items={data.items}
              processes={data.processes}
              today={data.today}
              dueSoonDays={data.dueSoonDays}
              scale={p.scale}
              readonly={p.readonly}
              phone={phone}
              hideDone={hideDone}
              tagOf={p.tagOf}
              save={p.save}
              isArchived={p.isArchived}
              onPick={p.onPick}
              onOpen={p.onOpen}
              onApi={p.onApi}
              onNotice={p.onNotice}
              onDragging={p.onDragging}
              highlighted={p.highlighted}
            />
          </div>
          <UndatedTable
            items={undated}
            processes={data.processes}
            colorOf={colorOf}
            onOpen={p.onOpen}
          />
        </>
      )}

      <AppDrawer
        opened={phone && pickedItem !== undefined}
        onClose={p.closePicked}
        position="bottom"
        title={m.sheet.title}
        closeButtonProps={{ 'aria-label': m.sheet.close }}
      >
        {pickedItem ? (
          <PickedSheet
            item={pickedItem}
            data={data}
            colorOf={colorOf}
            onOpen={() => {
              p.closePicked();
              p.onOpen(pickedItem.id);
            }}
          />
        ) : null}
      </AppDrawer>
      {p.conflict}
    </section>
  );
}

/** 日付未設定の欄（設計 7.8.3）。既定で開き、畳める。高さは最大 240px（中でスクロール） */
function UndatedTable({
  items,
  processes,
  colorOf,
  onOpen,
}: {
  items: GanttItem[];
  processes: GanttResponse['processes'];
  colorOf: (id: string) => { tag: string };
  onOpen: (id: string) => void;
}) {
  return (
    <details open className="gantt-undated">
      <summary>{m.undated.title(items.length)}</summary>
      {items.length === 0 ? (
        <Text size="sm">{m.undated.none}</Text>
      ) : (
        <div className="gantt-undated-scroll">
          <table className="task-table">
            <thead>
              <tr>
                <th scope="col">{m.undated.name}</th>
                <th scope="col">{m.undated.project}</th>
                <th scope="col">{m.undated.process}</th>
                <th scope="col">{m.undated.start}</th>
                <th scope="col">{m.undated.assignee}</th>
                <th scope="col">{m.undated.status}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((t) => (
                <tr key={t.id}>
                  <td>
                    <Button
                      variant="subtle"
                      size="compact-sm"
                      aria-label={m.undated.open(t.name)}
                      onClick={() => onOpen(t.id)}
                    >
                      <bdi>{t.name}</bdi>
                    </Button>
                  </td>
                  <td>
                    <bdi>{t.projectName}</bdi>
                  </td>
                  <td>
                    <bdi>{processes.find((x) => x.id === t.processId)?.name ?? m.noProcess}</bdi>
                  </td>
                  <td>{t.plannedStartDate ?? m.undated.noStart}</td>
                  <td>
                    <UserName user={t.plannedAssignee} />
                  </td>
                  <td>
                    <StatusBadge status={t.status} color={colorOf(t.status.id)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

/** スマートフォン：棒をタップしたときの要約（設計 7.8.7） */
function PickedSheet({
  item,
  data,
  colorOf,
  onOpen,
}: {
  item: GanttItem;
  data: GanttResponse;
  colorOf: (id: string) => { tag: string };
  onOpen: () => void;
}) {
  const kind = barKind(item, data.today, data.dueSoonDays);
  const end = item.plannedEndDate ? parseDate(item.plannedEndDate) : null;
  const start = item.plannedStartDate ? parseDate(item.plannedStartDate) : null;
  const period = end
    ? start
      ? rangeLabel(start, end)
      : m.sheet.startUnset(fmtMD(end))
    : m.sheet.noDue;
  return (
    <div>
      <dl className="gantt-sheet">
        <dt>{m.sheet.name}</dt>
        <dd>
          <bdi>{item.name}</bdi>
        </dd>
        <dt>{m.sheet.assignee}</dt>
        <dd>
          <UserName user={item.plannedAssignee} />
        </dd>
        <dt>{m.sheet.status}</dt>
        <dd>
          <StatusBadge status={item.status} color={colorOf(item.status.id)} />
        </dd>
        <dt>{m.sheet.period}</dt>
        <dd>{period}</dd>
        <dt>{m.sheet.due}</dt>
        <dd>{kind === 'overdue' ? m.due.overdue : kind === 'soon' ? m.due.soon : m.due.normal}</dd>
        <dt>{m.sheet.progress}</dt>
        <dd>{item.progress}%</dd>
      </dl>
      <Group mt="md" justify="flex-end">
        <Button onClick={onOpen}>{m.sheet.open}</Button>
      </Group>
    </div>
  );
}
