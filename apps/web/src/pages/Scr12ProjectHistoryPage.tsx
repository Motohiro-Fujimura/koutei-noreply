import { AppDrawer } from '../components/AppDrawer';
import { Badge, Button, Group, NativeSelect, Skeleton, Text, TextInput } from '@mantine/core';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { apiFetch, apiPath } from '../api/client';
import { ErrorDisplay, errorKindFromError } from '../components/ErrorDisplay';
import { LoadErrorCard } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { isApiError } from '../api/problem';
import { Changes, fieldLabel, opLabel, Value } from '../features/history/HistoryList';
import {
  fetchProjectHistory,
  projectHistoryKey,
  type ProjectHistoryFilter,
} from '../features/history/api';
import type { HistoryEntry } from '../features/history/types';
import { projectKey } from '../features/projects/ProjectInfoForm';
import { directoryQuery } from '../features/tasks/api';
import { useIsPhone } from '../hooks/useIsPhone';
import { formatDateTimeSeconds } from '../lib/datetime';
import { messages } from '../messages';
import { isUuid, type Project } from '../shared';

const m = messages.projectHistory;
const h = messages.history;

const NO_FILTER: ProjectHistoryFilter = { from: '', to: '', operation: '', actorId: '' };

/**
 * 表示の1行。CSV 取り込みで同じ取り込みの行は1行にまとめる（設計 7.12）。
 * `tasks` は読み込み済みのタスクの行数、`registered` は登録した総数（#40 の `importTaskCount`。W5-18）。
 */
type ImportGroup = {
  kind: 'import';
  importId: string;
  first: HistoryEntry;
  entries: HistoryEntry[];
  tasks: number;
  registered: number;
};
type Row = { kind: 'entry'; entry: HistoryEntry } | ImportGroup;

export function groupRows(entries: readonly HistoryEntry[]): Row[] {
  const rows: Row[] = [];
  const imports = new Map<string, ImportGroup>();
  for (const e of entries) {
    if (e.operation === 'import' && e.importId) {
      let row = imports.get(e.importId);
      if (!row) {
        row = {
          kind: 'import',
          importId: e.importId,
          first: e,
          entries: [],
          tasks: 0,
          registered: 0,
        };
        imports.set(e.importId, row);
        rows.push(row);
      }
      row.entries.push(e);
      if (e.entity.type === 'task') row.tasks += 1;
      if (typeof e.importTaskCount === 'number') row.registered = e.importTaskCount;
    } else {
      rows.push({ kind: 'entry', entry: e });
    }
  }
  // 総数が返っていない（古い応答）ときは、読み込み済みの件数にする
  for (const r of rows) if (r.kind === 'import' && r.registered === 0) r.registered = r.tasks;
  return rows;
}

/** 対象（タスクは詳細へのリンク。削除したタスクは開けない旨の名札。工程は名前の文字） */
function Target({ e }: { e: HistoryEntry }) {
  if (e.entity.type === 'process') return <bdi>{h.entityProcess(e.entity.name)}</bdi>;
  // 削除の操作の行に加え、後から削除されたタスクのそれ以前の行にも付ける（#40 の entity.isDeleted）
  if (e.operation === 'delete' || e.entity.isDeleted === true) {
    return (
      <span title={m.deletedNote}>
        <bdi>{e.entity.name}</bdi>{' '}
        <Badge color="gray" variant="outline">
          {m.deleted}
        </Badge>
        <span className="visually-hidden">（{m.deletedNote}）</span>
      </span>
    );
  }
  return (
    <Link to={`/tasks/${e.entity.id}`} aria-label={m.openTask(e.entity.name)}>
      <bdi>{e.entity.name}</bdi>
    </Link>
  );
}

function Cells({ e }: { e: HistoryEntry }) {
  if (e.operation !== 'update') {
    return (
      <>
        <td>{h.none}</td>
        <td>{h.none}</td>
        <td>{h.none}</td>
      </>
    );
  }
  if (e.field === 'memo') {
    return (
      <>
        <td>{fieldLabel(e)}</td>
        <td colSpan={2}>
          <Changes e={e} />
        </td>
      </>
    );
  }
  return (
    <>
      <td>{fieldLabel(e)}</td>
      <td>
        <Value text={e.oldValue} none={h.empty_value} />
      </td>
      <td>
        <Value text={e.newValue} none={h.empty_value} />
      </td>
    </>
  );
}

function ImportRow({ row, phone }: { row: ImportGroup; phone: boolean }) {
  const [open, setOpen] = useState(false);
  const first = row.first;
  const partial = row.tasks < row.registered;
  const detail = open ? (
    <>
      {partial ? <Text size="sm">{m.breakdownPartial(row.tasks, row.registered)}</Text> : null}
      <ul className="plain-list">
        {row.entries.map((e) => (
          <li key={e.id}>
            <bdi>
              {e.entity.type === 'process' ? h.entityProcess(e.entity.name) : e.entity.name}
            </bdi>
          </li>
        ))}
      </ul>
    </>
  ) : null;
  const toggle = (
    <Button
      size="compact-xs"
      variant="subtle"
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
    >
      {open ? m.hideBreakdown : m.breakdown}
    </Button>
  );
  if (phone) {
    return (
      <li className="history-card">
        <Text size="sm" fw={700}>
          {formatDateTimeSeconds(first.occurredAt)} <bdi>{first.actor.displayName}</bdi>{' '}
          {m.importRow(row.registered)} {toggle}
        </Text>
        {detail}
      </li>
    );
  }
  return (
    <tr>
      <td>{formatDateTimeSeconds(first.occurredAt)}</td>
      <td>
        <bdi>{first.actor.displayName}</bdi>
      </td>
      <td colSpan={5}>
        {m.importRow(row.registered)} {toggle}
        {detail}
      </td>
    </tr>
  );
}

function FilterForm({
  draft,
  setDraft,
  onApply,
  onClear,
  error,
  actors,
  actorsFailed,
}: {
  draft: ProjectHistoryFilter;
  setDraft: (f: ProjectHistoryFilter) => void;
  onApply: () => void;
  onClear: () => void;
  error: boolean;
  /** 操作者の候補（既存のユーザー一覧）。null は読み込み中・失敗 */
  actors: { id: string; displayName: string; isActive: boolean }[] | null;
  actorsFailed: boolean;
}): ReactNode {
  return (
    <form
      className="filter-box"
      role="search"
      aria-label={m.filters}
      onSubmit={(e) => {
        e.preventDefault();
        onApply();
      }}
    >
      <Group align="flex-end" gap="sm">
        <TextInput
          type="date"
          label={m.from}
          value={draft.from}
          onChange={(e) => setDraft({ ...draft, from: e.currentTarget.value })}
        />
        <TextInput
          type="date"
          label={m.to}
          value={draft.to}
          onChange={(e) => setDraft({ ...draft, to: e.currentTarget.value })}
        />
        <NativeSelect
          label={m.operation}
          value={draft.operation}
          onChange={(e) => setDraft({ ...draft, operation: e.currentTarget.value })}
          data={[
            { value: '', label: m.operationAll },
            ...(['create', 'update', 'delete', 'import'] as const).map((o) => ({
              value: o,
              label: h.operation[o] ?? o,
            })),
          ]}
        />
        <NativeSelect
          label={m.actor}
          value={draft.actorId}
          disabled={actors === null}
          onChange={(e) => setDraft({ ...draft, actorId: e.currentTarget.value })}
          data={[
            { value: '', label: m.actorAll },
            ...(actors ?? []).map((u) => ({
              value: u.id,
              label: u.isActive ? u.displayName : `${u.displayName}${m.actorInactive}`,
            })),
          ]}
        />
        <Button type="submit">{m.search}</Button>
        <Button type="button" variant="default" onClick={onClear}>
          {m.clear}
        </Button>
      </Group>
      {error ? (
        <Text role="alert" c="red.8" size="sm" mt="xs">
          {m.rangeOrder}
        </Text>
      ) : null}
      {actorsFailed ? (
        <Text size="sm" mt="xs">
          {m.actorsFailed}
        </Text>
      ) : null}
    </form>
  );
}

function ProjectHistory({ project }: { project: Project }) {
  const phone = useIsPhone();
  const [draft, setDraft] = useState<ProjectHistoryFilter>(NO_FILTER);
  const [applied, setApplied] = useState<ProjectHistoryFilter>(NO_FILTER);
  const [rangeError, setRangeError] = useState(false);
  const [sheet, setSheet] = useState(false);

  // 操作者の候補は既存のユーザー一覧（#8 directory）から。絞り込みの補助なので、失敗しても履歴は見られる
  const directory = useQuery(directoryQuery);
  const actors = useMemo(
    () => (directory.data ? directory.data.items : directory.isError ? [] : null),
    [directory.data, directory.isError],
  );

  const query = useInfiniteQuery({
    queryKey: projectHistoryKey(project.id, applied),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => fetchProjectHistory(project.id, applied, pageParam, signal),
    getNextPageParam: (last) =>
      last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined,
    refetchOnWindowFocus: false,
  });

  const apply = () => {
    if (draft.from && draft.to && draft.from > draft.to) {
      setRangeError(true);
      return;
    }
    setRangeError(false);
    setApplied(draft);
    setSheet(false);
  };
  const clear = () => {
    setRangeError(false);
    setDraft(NO_FILTER);
    setApplied(NO_FILTER);
    setSheet(false);
  };
  const form = (
    <FilterForm
      draft={draft}
      setDraft={setDraft}
      onApply={apply}
      onClear={clear}
      error={rangeError}
      actors={actors}
      actorsFailed={directory.isError}
    />
  );

  const entries = (query.data?.pages ?? []).flatMap((p) => p.items);
  // 大きな取り込みの直後（読み込んだ最後のページが取り込みの行だけで、まだ続きがある）：
  // 取り込み以外の操作で絞ると、それより前の履歴に届くことを案内する（RV5-002 の残り。設計 19.4 の 4）
  const lastPageItems = query.data?.pages.at(-1)?.items ?? [];
  const importRunsOn =
    query.hasNextPage &&
    applied.operation !== 'import' &&
    lastPageItems.length > 0 &&
    lastPageItems.every((e) => e.operation === 'import');
  const total = query.data?.pages[0]?.total ?? 0;
  const rows = groupRows(entries);
  const filtered =
    applied.from !== '' || applied.to !== '' || applied.operation !== '' || applied.actorId !== '';

  let body: ReactNode;
  if (query.isPending) {
    body = (
      <div role="status" aria-busy="true" aria-label={m.loading}>
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} height={28} mb={4} />
        ))}
      </div>
    );
  } else if (query.isError && entries.length === 0) {
    body = (
      <LoadErrorCard
        message={m.loadFailed}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (entries.length === 0) {
    body = <Text role="status">{filtered ? m.empty : m.emptyNoFilter}</Text>;
  } else if (phone) {
    body = (
      <ul className="plain-list history-cards" aria-label={h.tableLabel}>
        {rows.map((r) =>
          r.kind === 'import' ? (
            <ImportRow key={`i${r.importId}`} row={r} phone />
          ) : (
            <li key={r.entry.id} className="history-card">
              <Text size="sm" fw={700}>
                {formatDateTimeSeconds(r.entry.occurredAt)} <bdi>{r.entry.actor.displayName}</bdi>{' '}
                {opLabel(r.entry)}
              </Text>
              <Text size="sm">
                <Target e={r.entry} />
              </Text>
              {r.entry.operation === 'update' ? (
                <Text size="sm">
                  {fieldLabel(r.entry)}：<Changes e={r.entry} />
                </Text>
              ) : null}
            </li>
          ),
        )}
      </ul>
    );
  } else {
    body = (
      <div className="history-scroll">
        <table className="task-table" aria-label={h.tableLabel}>
          <thead>
            <tr>
              <th scope="col">{m.cols.at}</th>
              <th scope="col">{m.cols.actor}</th>
              <th scope="col">{m.cols.operation}</th>
              <th scope="col">{m.cols.target}</th>
              <th scope="col">{m.cols.field}</th>
              <th scope="col">{m.cols.before}</th>
              <th scope="col">{m.cols.after}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) =>
              r.kind === 'import' ? (
                <ImportRow key={`i${r.importId}`} row={r} phone={false} />
              ) : (
                <tr key={r.entry.id}>
                  <td>{formatDateTimeSeconds(r.entry.occurredAt)}</td>
                  <td>
                    <bdi>{r.entry.actor.displayName}</bdi>
                  </td>
                  <td>{opLabel(r.entry)}</td>
                  <td>
                    <Target e={r.entry} />
                  </td>
                  <Cells e={r.entry} />
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <section data-scr="SCR-12">
      <Group justify="space-between" align="flex-start" mb="md">
        <PageHeading title={m.title(project.name)} />
        <Button component={Link} to={`/projects/${project.id}`} variant="default">
          {m.back}
        </Button>
      </Group>
      {phone ? (
        <>
          <Button variant="default" mb="sm" aria-haspopup="dialog" onClick={() => setSheet(true)}>
            {m.filterSheet}
          </Button>
          <AppDrawer
            opened={sheet}
            onClose={() => setSheet(false)}
            title={m.filterSheet}
            position="bottom"
          >
            {form}
          </AppDrawer>
        </>
      ) : (
        form
      )}
      {body}
      {entries.length > 0 ? (
        <Group mt="sm" gap="sm" align="center">
          <Text size="sm">{h.count(entries.length, total)}</Text>
          {query.isFetchingNextPage ? <Text size="sm">{h.loadingMore}</Text> : null}
          {importRunsOn ? <Text size="sm">{m.importRunsOn}</Text> : null}
          {query.isFetchNextPageError ? (
            <>
              <Text size="sm" role="alert">
                {h.moreFailed}
              </Text>
              <Button
                size="compact-sm"
                variant="default"
                onClick={() => void query.fetchNextPage()}
              >
                {h.retry}
              </Button>
            </>
          ) : query.hasNextPage && !query.isFetchingNextPage ? (
            <Button size="compact-sm" variant="default" onClick={() => void query.fetchNextPage()}>
              {h.more}
            </Button>
          ) : null}
        </Group>
      ) : null}
    </section>
  );
}

/** SCR-12 プロジェクトの変更履歴（DES-016・REQ-046）。管理者だけ（入口の AdminGate。スマートフォンは閲覧のみで可） */
export function ProjectHistoryPage() {
  const { id = '' } = useParams();
  const valid = isUuid(id);
  const project = useQuery({
    queryKey: projectKey(id),
    queryFn: ({ signal }) => apiFetch<Project>(apiPath`/projects/${id}`, { signal }),
    enabled: valid,
  });
  if (!valid) return <ErrorDisplay kind="notFound" />;
  if (project.isPending) {
    return (
      <div role="status" aria-busy="true" aria-label={messages.loading}>
        <PageHeading title={m.pageTitle} />
        <Skeleton height={28} />
      </div>
    );
  }
  if (project.isError) {
    return (
      <ErrorDisplay
        kind={errorKindFromError(project.error)}
        requestId={isApiError(project.error) ? project.error.requestId : undefined}
      />
    );
  }
  return <ProjectHistory project={project.data} />;
}
