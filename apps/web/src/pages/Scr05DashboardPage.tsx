import { Anchor, Button, Group, NativeSelect, Progress, Skeleton, Text } from '@mantine/core';
import { usePrefetchQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Range,
} from '@tanstack/react-virtual';
import { Fragment, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { useSession } from '../api/session';
import { LoadErrorCard } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { dashboardKey, fetchDashboard } from '../features/dashboard/api';
import { CellTip, type CellTipHandle } from '../features/dashboard/CellTip';
import { settingsQuery } from '../features/settings/api';
import {
  formatMonthDayTime,
  sortProjects,
  sumStatusCounts,
  type ProjectSort,
} from '../features/dashboard/format';
import type { DashboardResponse, DashboardTask, SecurityEvent } from '../features/dashboard/types';
import { reflectViews } from '../features/sync/applySync';
import { useSyncPoll } from '../features/sync/useSyncPoll';
import { FilterLoadNotice } from '../features/tasks/FilterLoadNotice';
import { DueBadge, dueOf, StatusBadge, useStatuses, UserName } from '../features/tasks/parts';
import { formatDate } from '../features/tasks/rules';
import { canWriteTasks } from '../features/tasks/taskAccess';
import { useContextFilters } from '../features/tasks/useContextFilters';
import { useOpenTask, useViewParams } from '../features/tasks/viewContext';
import { messages } from '../messages';

const m = messages.dashboard;
const MAX_EVENTS = 5;
/** 期限一覧の行の高さの見込み（SCR-06 と同じ。実寸を測る）・前後の余分な行数 */
const ROW_HEIGHT = 37;
const OVERSCAN = 12;
/** 枠の高さが測れない（0）ときの見込み。描く行がなくならないようにする（jsdom など） */
const FALLBACK_RECT = { width: 1024, height: 800 };

/** 「一覧で見る」の行き先：コンテキストバーの条件（プロジェクト・自分のタスク）を引き継ぐ（設計 7.5） */
function listLink(params: URLSearchParams, due: 'overdue' | 'soon'): string {
  const q = new URLSearchParams();
  const project = params.get('project');
  if (project) q.set('project', project);
  if (params.get('me') === '1') q.set('me', '1');
  q.set('due', due);
  return `/tasks?${q.toString()}`;
}

/**
 * SCR-05 ダッシュボード（DES-015・DES-122。管理者にはセキュリティのお知らせ DES-127）。
 * 閲覧のみ。期限切れ・期限間近の件数と一覧、状態別の件数、プロジェクトごとの進み具合。
 * 件数は一覧の行数と一致する（REQ-041）ので、一覧は途中で切らず枠内でスクロールする。
 */
export function DashboardPage() {
  const { params } = useViewParams();
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const { filters, ready, failed, retry } = useContextFilters(params);
  const key = dashboardKey(filters);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchDashboard(filters, signal),
    placeholderData: (prev) => prev,
    enabled: ready,
  });
  const data = query.data;
  // 状態の設定（色・完了扱い）は本体（DashboardBody）が使う。本体が出てから取り始めると、取得が描画の後ろに
  // 並び、届いた時点で全行を描き直す（BUG-008）。ダッシュボードの取得と同時に取り始める（購読はしない）
  usePrefetchQuery(settingsQuery);

  // 変更確認（20秒）。ダッシュボードは件数の画面なので、強調はせず取り直すだけ
  useSyncPoll({
    cursor: data?.cursor,
    projectIds: filters.projects,
    reflect: async () => {
      await reflectViews(queryClient);
    },
  });

  const header = (
    <Group justify="space-between" align="flex-start" mb="md">
      <PageHeading title={m.title} />
      {data ? <Text size="sm">{m.target(data.projects.length, filters.mine)}</Text> : null}
    </Group>
  );

  if (query.isPending && !data) {
    return (
      <section data-scr="SCR-05">
        {header}
        <div role="status" aria-busy="true" aria-label={m.loading} className="dash-tiles">
          <Skeleton height={120} />
          <Skeleton height={120} />
          <Skeleton height={120} />
        </div>
        <Skeleton height={240} mt="md" />
      </section>
    );
  }
  if (query.isError && !data) {
    return (
      <section data-scr="SCR-05">
        {header}
        <LoadErrorCard
          message={m.loadFailed(m.title)}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      </section>
    );
  }
  if (!data) return <section data-scr="SCR-05">{header}</section>;

  const role = session?.user.role;
  return (
    <section data-scr="SCR-05">
      {header}
      <FilterLoadNotice failed={failed} onRetry={retry} />
      {role === 'admin' && data.securityEvents?.length ? (
        <SecurityNotices events={data.securityEvents} />
      ) : null}
      <DashboardBody data={data} params={params} canCreate={canWriteTasks(role)} />
    </section>
  );
}

function DashboardBody({
  data,
  params,
  canCreate,
}: {
  data: DashboardResponse;
  params: URLSearchParams;
  canCreate: boolean;
}) {
  const { colorOf, statuses } = useStatuses();
  const { create, open } = useOpenTask();
  const totalTasks = data.projects.reduce((n, p) => n + p.taskCount, 0);

  if (data.projects.length === 0) {
    return (
      <Text role="status" mt="md">
        {m.emptyNoProject}
      </Text>
    );
  }
  if (totalTasks === 0) {
    return (
      <div role="status" className="dash-empty">
        <Text>{m.emptyNoTask}</Text>
        {canCreate ? (
          <Button mt="sm" onClick={() => create({})}>
            {m.create}
          </Button>
        ) : null}
      </div>
    );
  }

  const counts = sumStatusCounts(data.projects);
  const isDone = (id: string) => statuses.find((s) => s.id === id)?.isDone ?? false;
  // 期限切れ（超過日数が多い順＝予定終了日の昇順）→ 期限間近（残りが少ない順）。API の順のまま全件
  const rows = [...data.overdue.items, ...data.dueSoon.items];

  return (
    <>
      <div className="dash-tiles">
        <Tile
          kind="overdue"
          title={m.overdue.title}
          icon="⚠"
          count={data.overdue.count}
          countText={m.overdue.count(data.overdue.count)}
          to={listLink(params, 'overdue')}
          link={m.overdue.link}
        />
        <Tile
          kind="soon"
          title={m.soon.title(data.dueSoonDays)}
          icon="⏰"
          count={data.dueSoon.count}
          countText={m.soon.count(data.dueSoon.count)}
          to={listLink(params, 'soon')}
          link={m.soon.link}
        />
        <section className="dash-tile dash-status" aria-labelledby="dash-status-title">
          <h2 id="dash-status-title">{m.statusCounts.title}</h2>
          {counts.length === 0 ? (
            <Text size="sm">{m.statusCounts.none}</Text>
          ) : (
            <ul className="plain-list dash-chips">
              {counts.map((c) => (
                <li key={c.statusId}>
                  <StatusBadge
                    status={{ id: c.statusId, name: c.statusName, isDone: isDone(c.statusId) }}
                    color={colorOf(c.statusId)}
                  />{' '}
                  <strong>{c.count}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="dash-main">
        <section aria-labelledby="dash-due-title" className="dash-panel">
          <h2 id="dash-due-title">{m.dueList.title(rows.length)}</h2>
          {rows.length === 0 ? (
            <Text size="sm" role="status">
              <span aria-hidden="true">✓ </span>
              {m.dueList.empty}
            </Text>
          ) : (
            <DueTable rows={rows} data={data} colorOf={colorOf} onOpen={open} />
          )}
        </section>
        <ProjectCards data={data} colorOf={colorOf} isDone={isDone} />
      </div>
    </>
  );
}

function Tile({
  kind,
  title,
  icon,
  count,
  countText,
  to,
  link,
}: {
  kind: 'overdue' | 'soon';
  title: string;
  icon: string;
  count: number;
  countText: string;
  to: string;
  link: string;
}) {
  // 0 件は灰色の文字。枠の太さは変えない（件数は文字で出ているため。設計 DES-122）
  return (
    <section
      className={`dash-tile dash-tile-${kind}${count === 0 ? ' dash-zero' : ''}`}
      aria-labelledby={`dash-${kind}-title`}
    >
      <h2 id={`dash-${kind}-title`}>
        <span aria-hidden="true">{icon} </span>
        {title}
      </h2>
      <p className="dash-count">{countText}</p>
      <Anchor component={Link} to={to}>
        {link}
      </Anchor>
    </section>
  );
}

function DueTable({
  rows,
  data,
  colorOf,
  onOpen,
}: {
  rows: DashboardTask[];
  data: DashboardResponse;
  colorOf: (id: string) => { tag: string };
  onOpen: (id: string) => void;
}) {
  const t = m.dueList.cols;
  // 行の仮想化（設計 7.5「期限一覧の描画の省略」・ADR-012。BUG-008 の D1）。SCR-06 と同じ方式
  const wrapRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- 仮想スクロールの部品の既知の制約（メモ化しない）
  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => wrapRef.current,
    estimateSize: () => ROW_HEIGHT,
    measureElement: (el, entry) =>
      Math.round(entry?.borderBoxSize[0]?.blockSize ?? el.getBoundingClientRect().height) ||
      ROW_HEIGHT,
    overscan: OVERSCAN,
    rangeExtractor: keepFocusedRow,
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => cb(rect.height === 0 ? FALLBACK_RECT : rect)),
    getItemKey: (i) => rows[i]?.id ?? i,
  });
  const tip = useRef<CellTipHandle>(null);
  const vItems = virt.getVirtualItems();
  const top = vItems[0]?.start ?? 0;
  const bottom = virt.getTotalSize() - (vItems[vItems.length - 1]?.end ?? 0);
  return (
    <>
      <div
        ref={wrapRef}
        className="dash-due-scroll"
        // 固定した見出しの行（行と同じ高さ）に、焦点のある行が隠れないように（WCAG 2.4.11。UI-005・RVG-014）
        style={{ scrollPaddingTop: ROW_HEIGHT }}
        // 名札は枠に 1 つだけ。イベントの委譲で出す（設計 7.5 ②。UI-004）
        onMouseOver={(e) => tip.current?.hover(e.target)}
        onFocus={() => tip.current?.refresh()}
        onMouseLeave={(e) => tip.current?.leave(e.relatedTarget)}
        onBlur={() => tip.current?.refresh()}
      >
        <table
          className="task-table dash-due-table"
          aria-labelledby="dash-due-title"
          aria-rowcount={rows.length + 1}
        >
          <colgroup>
            <col className="dash-col-due" />
            <col className="dash-col-name" />
            <col className="dash-col-project" />
            <col className="dash-col-end" />
            <col className="dash-col-assignee" />
            <col className="dash-col-status" />
          </colgroup>
          <thead>
            <tr aria-rowindex={1}>
              <th scope="col">{t.due}</th>
              <th scope="col">{t.name}</th>
              <th scope="col">{t.project}</th>
              <th scope="col">{t.end}</th>
              <th scope="col">{t.assignee}</th>
              <th scope="col">{t.status}</th>
            </tr>
          </thead>
          <tbody>
            {top > 0 ? (
              <tr aria-hidden="true">
                <td colSpan={6} style={spacer(top)} />
              </tr>
            ) : null}
            {vItems.map((vi, n) => {
              const task = rows[vi.index];
              if (!task) return null;
              // 焦点の行を足すと番号が飛ぶ（keepFocusedRow）。前の行との間の高さを空白の行で埋める
              const prevEnd = n > 0 ? (vItems[n - 1]?.end ?? vi.start) : vi.start;
              const gap = vi.start - prevEnd;
              const due = dueOf(
                task.plannedEndDate,
                data.today,
                data.dueSoonDays,
                task.status.isDone,
              );
              return (
                <Fragment key={task.id}>
                  {gap > 0 ? (
                    <tr aria-hidden="true">
                      <td colSpan={6} style={spacer(gap)} />
                    </tr>
                  ) : null}
                  <tr
                    ref={virt.measureElement}
                    data-index={vi.index}
                    data-task-id={task.id}
                    aria-rowindex={vi.index + 2}
                    className={due?.kind === 'overdue' ? 'row-overdue' : 'row-soon'}
                  >
                    <td data-tip={due ? dueText(due) : undefined}>
                      <DueBadge due={due} />
                    </td>
                    <td data-tip={task.name}>
                      <Anchor
                        href={`/tasks/${encodeURIComponent(task.id)}`}
                        aria-label={m.dueList.open(task.name)}
                        onClick={(e) => {
                          e.preventDefault();
                          tip.current?.dismiss();
                          onOpen(task.id);
                        }}
                      >
                        <bdi>{task.name}</bdi>
                      </Anchor>
                    </td>
                    <td data-tip={task.project.name}>
                      <bdi>{task.project.name}</bdi>
                    </td>
                    <td>{formatDate(task.plannedEndDate)}</td>
                    <td data-tip={task.plannedAssignee?.displayName}>
                      <UserName user={task.plannedAssignee} />
                    </td>
                    <td data-tip={task.status.name}>
                      <StatusBadge status={task.status} color={colorOf(task.status.id)} />
                    </td>
                  </tr>
                </Fragment>
              );
            })}
            {bottom > 0 ? (
              <tr aria-hidden="true">
                <td colSpan={6} style={spacer(bottom)} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <CellTip ref={tip} frame={wrapRef} headerHeight={ROW_HEIGHT} rows={rows} />
    </>
  );
}

/** 期限バッジの全文（省略されたときの名札用） */
const dueText = (due: { kind: 'overdue' | 'soon'; days: number }): string =>
  due.kind === 'overdue' ? messages.tasks.due.overdue(due.days) : messages.tasks.due.soon(due.days);

/** 仮想スクロールの上下の余白の行（高さだけを持つ。高さ 0 のときは出さない） */
const spacer = (height: number): CSSProperties => ({ height, padding: 0, border: 0 });

/** 描く範囲（前後の余分つき）に、焦点のある行を足す。焦点が body へ落ちないように（設計 5.10） */
function keepFocusedRow(range: Range): number[] {
  const indexes = defaultRangeExtractor(range);
  const active = typeof document === 'undefined' ? null : document.activeElement;
  const row = active?.closest('.dash-due-table tr[data-index]');
  const focused = row ? Number(row.getAttribute('data-index')) : NaN;
  if (Number.isInteger(focused) && focused >= 0 && focused < range.count) {
    if (!indexes.includes(focused)) {
      indexes.push(focused);
      indexes.sort((x, y) => x - y);
    }
  }
  return indexes;
}

function ProjectCards({
  data,
  colorOf,
  isDone,
}: {
  data: DashboardResponse;
  colorOf: (id: string) => { tag: string };
  isDone: (id: string) => boolean;
}) {
  const [sort, setSort] = useState<ProjectSort>('name');
  const list = sortProjects(data.projects, sort);
  return (
    <section aria-labelledby="dash-projects-title" className="dash-panel">
      <Group justify="space-between" align="flex-end">
        <h2 id="dash-projects-title">{m.projects.title}</h2>
        <NativeSelect
          label={m.projects.sort}
          value={sort}
          onChange={(e) => setSort(e.currentTarget.value === 'progress' ? 'progress' : 'name')}
          data={[
            { value: 'name', label: m.projects.sortName },
            { value: 'progress', label: m.projects.sortProgress },
          ]}
        />
      </Group>
      <ul className="plain-list dash-projects">
        {list.map((p) => (
          <li key={p.id} className="dash-project">
            <Anchor
              component={Link}
              to={`/projects/${encodeURIComponent(p.id)}`}
              aria-label={m.projects.open(p.name)}
              fw={700}
            >
              <bdi>{p.name}</bdi>
            </Anchor>{' '}
            <Text component="span" size="sm">
              <bdi>{m.projects.category(p.category.name)}</bdi>
            </Text>
            {p.progressPercent === null ? (
              <Text size="sm">
                {m.projects.progress} {m.projects.noTasks}
              </Text>
            ) : (
              <Group gap="xs" wrap="nowrap">
                <Text size="sm" component="span">
                  {m.projects.progress}
                </Text>
                <Progress value={p.progressPercent} aria-hidden="true" style={{ flex: 1 }} />
                <strong>{p.progressPercent}%</strong>
                <Text size="sm" component="span">
                  {m.projects.taskCount(p.taskCount)}
                </Text>
              </Group>
            )}
            <ul className="plain-list dash-chips" aria-label={m.projects.statusLabel}>
              {p.statusCounts.map((s) => (
                <li key={s.statusId}>
                  <StatusBadge
                    status={{ id: s.statusId, name: s.statusName, isDone: isDone(s.statusId) }}
                    color={colorOf(s.statusId)}
                  />{' '}
                  {s.count}
                </li>
              ))}
              {p.overdueCount > 0 ? (
                <li className="dash-overdue-mark">
                  <span aria-hidden="true">⚠ </span>
                  {m.projects.overdue(p.overdueCount)}
                </li>
              ) : null}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * セキュリティのお知らせ（DES-127。管理者だけ）。直近7日、1件1行で最大5件、超える分は［すべて表示］。
 * 閉じるボタンは付けない（7日で消える）。名前は利用者が入力した値なので文字として出す。
 */
function SecurityNotices({ events }: { events: SecurityEvent[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.slice(0, MAX_EVENTS);
  const t = m.security;
  return (
    <section className="dash-security" aria-labelledby="dash-security-title">
      <h2 id="dash-security-title">
        <span aria-hidden="true">⚠ </span>
        {t.title}
      </h2>
      <ul className="plain-list">
        {shown.map((e, i) => (
          <li key={`${e.kind}-${e.occurredAt}-${i}`}>
            <bdi>
              {t.event(
                e.kind,
                e.targetUser.displayName,
                formatMonthDayTime(e.occurredAt),
                e.actor ? t.by(e.actor.displayName) : '',
              )}
            </bdi>
          </li>
        ))}
      </ul>
      {events.length > MAX_EVENTS ? (
        <Button size="compact-sm" variant="default" onClick={() => setAll((v) => !v)}>
          {all ? t.showLess : t.showAll}
        </Button>
      ) : null}
      <Text size="sm" mt="xs">
        {t.footer}
      </Text>
    </section>
  );
}
