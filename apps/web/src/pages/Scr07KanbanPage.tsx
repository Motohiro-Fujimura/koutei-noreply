import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Button, Group, Progress, Skeleton, Text } from '@mantine/core';
import { AppModal } from '../components/AppModal';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { apiFetch, apiPath } from '../api/client';
import { isApiError, type ApiError } from '../api/problem';
import { useSession } from '../api/session';
import { ConflictDialog } from '../components/ConflictDialog';
import { LoadErrorCard } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { fetchKanban, fetchTaskTotal, invalidateTaskViews, kanbanKey } from '../features/tasks/api';
import { FilterLoadNotice } from '../features/tasks/FilterLoadNotice';
import { CardButton, CardMoreMenu } from '../features/tasks/KanbanCardActions';
import { VirtualCards, type CardSlot, type RecentCard } from '../features/tasks/KanbanColumnList';
import { FilterBar } from '../features/tasks/FilterBar';
import { hasOwnFilters, rangeOrderError } from '../features/tasks/filters';
import {
  columnDroppableId,
  createKeyboardCoordinates,
  dropTargetFromOver,
} from '../features/tasks/kanbanDnd';
import {
  applyMove,
  findCard,
  isNoop,
  neighborsAfterMove,
  relativeIndex,
  revertMove,
} from '../features/tasks/kanbanOps';
import {
  DueBadge,
  dueOf,
  isArchivedProject,
  StatusChoice,
  UserName,
  Variance,
} from '../features/tasks/parts';
import { formatHours, formatShortDate } from '../features/tasks/rules';
import { canWriteTasks } from '../features/tasks/taskAccess';
import type { KanbanCard, KanbanColumn, KanbanResponse } from '../features/tasks/types';
import { useTaskFilters } from '../features/tasks/useTaskFilters';
import { useOpenTask, useViewParams } from '../features/tasks/viewContext';
import { useIsPhone } from '../hooks/useIsPhone';
import { reflectViews } from '../features/sync/applySync';
import { isOwnWrite, recordOwnWrite } from '../features/sync/ownWrites';
import { useChangeHighlight } from '../features/sync/useChangeHighlight';
import { useSyncPoll } from '../features/sync/useSyncPoll';
import { describeApiError } from '../lib/apiMessage';
import { stateColor } from '../lib/stateColor';
import { messages } from '../messages';

const m = messages.tasks.kanban;
const tm = messages.tasks;

type Color = ReturnType<typeof stateColor>;

/** 読み上げのための、つかんでいるカードの名前と位置（ドラッグの途中で更新する） */
interface Spoken {
  name: string;
  status: string;
  index: number;
  /** 前回の読み上げのあとに位置が変わったか（つかんだ直後の「同じ位置」を読み上げない） */
  moved: boolean;
}

/**
 * SCR-07 かんばん（DES-012・DES-108・DES-120）。ドラッグは dnd-kit（ADR-008）：ポインターは6px動いてから、
 * キーボードは Space でつかみ ← → ↑ ↓ で動かして Space で置く（読み上げは日本語）。
 * 代替の ◀▶・⋮ も残す。スマートフォンはドラッグを使わない（実装メモ W3-9）。
 */
export function KanbanPage() {
  const { params, setParams } = useViewParams();
  const { filters, ready: filtersReady, failed, retry } = useTaskFilters();
  const phone = useIsPhone();
  const queryClient = useQueryClient();
  const { open, create } = useOpenTask();
  const { data: session } = useSession();
  const writableRole = canWriteTasks(session?.user.role);
  const key = kanbanKey(filters);
  const rangeInvalid = rangeOrderError(filters.due);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchKanban(filters, signal),
    placeholderData: (prev) => prev,
    enabled: filtersReady && !rangeInvalid,
  });
  const own = hasOwnFilters(filters);
  const allCount = useQuery({
    queryKey: ['tasks', 'count', filters.projects, filters.archived, filters.mine],
    queryFn: ({ signal }) =>
      fetchTaskTotal({ ...filters, plan: [], actual: [], status: [], due: null }, signal),
    enabled: own && filtersReady && !rangeInvalid,
  });

  const columns = query.data?.columns ?? [];
  const today = query.data?.today ?? '';
  const soonDays = query.data?.dueSoonDays ?? 3;
  const colorOf = (i: number) => stateColor(i + 1, columns.length || 5);

  // ---- 状態 ----
  const [activeId, setActiveId] = useState<string | null>(null);
  /** ドラッグ中に描く盤（動かした後の形。確定は置いたとき） */
  const [preview, setPreview] = useState<KanbanColumn[] | null>(null);
  // 描いている盤の置き場（ドラッグ中だけ中身がある。キーボードの座標の関数も読む）
  const live = useRef<KanbanColumn[] | null>(null);
  const spoken = useRef<Spoken | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [conflict, setConflict] = useState<{ error: ApiError; operation: string } | null>(null);
  const [picker, setPicker] = useState<KanbanCard | null>(null);
  /** キーボードでつかんでいるか（列を、つかんだカードが見える位置へスクロールし続けるため） */
  const [kbDrag, setKbDrag] = useState(false);
  /** 直前に置いた・取り消した・動かしたカード（仮想化で描画から外さない。7.7.5） */
  const [recent, setRecent] = useState<RecentCard | null>(null);
  const recentSeq = useRef(0);
  const markRecent = useCallback((id: string, focus: boolean, scroll = false) => {
    recentSeq.current += 1;
    const seq = recentSeq.current;
    setRecent((r) => (r?.id === id && !focus && !scroll ? r : { id, focus, scroll, seq }));
  }, []);
  const onFocusCard = useCallback((id: string | null) => {
    setRecent((r) => (r && id !== null && id !== r.id ? null : r));
  }, []);
  const boardRef = useRef<HTMLDivElement>(null);
  const highlight = useChangeHighlight();
  const cardsRef = useRef<readonly string[]>([]);
  useEffect(() => {
    cardsRef.current = columns.flatMap((c) => c.cards.map((x) => x.id));
  });

  // 変更確認（20秒。設計 5.3）：ドラッグ中・移動の保存中は他の人の変更の反映を保留し、終わったあとに反映する（7.7.5）
  useSyncPoll({
    cursor: query.data?.cursor,
    projectIds: filters.projects,
    hold: activeId !== null || busyIds.size > 0,
    reflect: async (changes) => {
      const before = new Set(cardsRef.current);
      await reflectViews(queryClient);
      const versions = new Map(
        (queryClient.getQueryData<KanbanResponse>(key)?.columns ?? []).flatMap((c) =>
          c.cards.map((x) => [x.id, x.version] as const),
        ),
      );
      const after = new Set(versions.keys());
      // 自分の書き込みの結果は強調・件数に数えない（RV4-002・003）
      const touched = [
        ...changes.taskIds.filter(
          (id) => after.has(id) && !isOwnWrite(id, versions.get(id) ?? null),
        ),
        ...changes.deletedTaskIds.filter(
          (id) => before.has(id) && !after.has(id) && !isOwnWrite(id, null),
        ),
      ];
      highlight.mark(
        touched.filter((id) => after.has(id)),
        changes.wholesale ? 0 : touched.length,
        messages.sync.reflected,
      );
    },
  });

  const shown = preview ?? columns;
  const canMove = (card: KanbanCard) => writableRole && !isArchivedProject(card.project);
  const dragEnabled = !phone;

  /** いまの確定した盤（取得済みの内容）。ドラッグの途中の盤は含まない */
  const truth = () => queryClient.getQueryData<KanbanResponse>(key)?.columns ?? [];

  // ---- 移動の確定（楽観的な更新。失敗したときはそのカードだけ戻す） ----
  const commitMove = async (cardId: string, toCol: number, toIndex: number) => {
    const current = truth();
    const from = findCard(current, cardId);
    const target = current[toCol];
    const original = from ? current[from.col]?.cards[from.index] : undefined;
    if (!from || !target || !original || busyIds.has(cardId)) return;
    if (isNoop(current, cardId, toCol, toIndex)) return;
    const fromStatus = current[from.col]?.status.name ?? '';
    const neighbors = neighborsAfterMove(current, cardId, toCol, toIndex);
    queryClient.setQueryData<KanbanResponse>(key, (prev) =>
      prev ? { ...prev, columns: applyMove(prev.columns, cardId, toCol, toIndex) } : prev,
    );
    markRecent(cardId, false);
    setBusyIds((s) => new Set(s).add(cardId));
    try {
      const saved = await apiFetch<{ version: number; progress: number }>(
        apiPath`/tasks/${cardId}/move`,
        {
          method: 'POST',
          body: { version: original.version, statusId: target.status.id, ...neighbors },
        },
      );
      recordOwnWrite(cardId, saved.version);
      queryClient.setQueryData<KanbanResponse>(key, (prev) =>
        prev
          ? {
              ...prev,
              columns: prev.columns.map((c) => ({
                ...c,
                cards: c.cards.map((x) =>
                  x.id === cardId ? { ...x, version: saved.version, progress: saved.progress } : x,
                ),
              })),
            }
          : prev,
      );
      // 一覧など、ほかの画面の表示を取り直す（`/sync` が入るまでの方式。実装メモ W3-4）
      void queryClient.invalidateQueries({ queryKey: ['tasks', 'list'] });
    } catch (e) {
      // 失敗したカードだけを元へ戻す。重なって成功した別の移動は残す（RV3-005）
      queryClient.setQueryData<KanbanResponse>(key, (prev) =>
        prev
          ? { ...prev, columns: revertMove(prev.columns, original, from.col, from.index) }
          : prev,
      );
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
        setConflict({
          error: e,
          operation: m.moveOp(original.name, fromStatus, target.status.name),
        });
      } else if (isApiError(e) && e.code === 'POSITION_STALE') {
        void queryClient.invalidateQueries({ queryKey: ['tasks', 'kanban'] });
        notifications.show({ message: m.stale, color: 'yellow', autoClose: 4000 });
      } else if (isApiError(e) && e.code === 'PROJECT_ARCHIVED') {
        notifications.show({ message: messages.common.archived.body, color: 'red' });
        void queryClient.invalidateQueries({ queryKey: ['tasks', 'kanban'] });
      } else {
        notifications.show({ message: describeApiError(e).message, color: 'red' });
      }
    } finally {
      setBusyIds((s) => {
        const next = new Set(s);
        next.delete(cardId);
        return next;
      });
    }
  };

  const stepColumn = (card: KanbanCard, delta: -1 | 1) => {
    const pos = findCard(columns, card.id);
    if (!pos) return;
    const to = pos.col + delta;
    const len = columns[to]?.cards.length ?? 0;
    // 隣の列の末尾に入る
    void commitMove(card.id, to, len);
  };

  const moveWithin = (card: KanbanCard, where: 'top' | 'up' | 'down' | 'bottom') => {
    const pos = findCard(columns, card.id);
    const idx = relativeIndex(columns, card.id, where);
    if (pos && idx !== null) {
      markRecent(card.id, false, true);
      void commitMove(card.id, pos.col, idx);
    }
  };

  // ---- ドラッグ（dnd-kit） ----
  const speak = (board: readonly KanbanColumn[], id: string): Spoken | null => {
    const pos = findCard(board, id);
    const card = pos ? board[pos.col]?.cards[pos.index] : undefined;
    if (!pos || !card) return null;
    return {
      name: card.name,
      status: board[pos.col]?.status.name ?? '',
      index: pos.index,
      moved: false,
    };
  };
  const finishDrag = (id?: string) => {
    live.current = null;
    setKbDrag(false);
    if (id) markRecent(id, true);
    setActiveId(null);
    setPreview(null);
  };
  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    live.current = truth();
    setKbDrag(e.activatorEvent instanceof KeyboardEvent);
    setRecent(null);
    spoken.current = speak(live.current, id);
    setActiveId(id);
    setPreview(live.current);
  };
  const onDragOver = (e: DragOverEvent) => {
    const { active, over } = e;
    const board = live.current;
    if (!over || !board) return;
    const id = String(active.id);
    const target = dropTargetFromOver(board, id, String(over.id), {
      activeTop: active.rect.current.translated?.top ?? null,
      overTop: over.rect.top,
      overHeight: over.rect.height,
    });
    if (!target || isNoop(board, id, target.col, target.index)) return;
    live.current = applyMove(board, id, target.col, target.index);
    const next = speak(live.current, id);
    spoken.current = next && { ...next, moved: true };
    setPreview(live.current);
  };
  const onDragEnd = (e: DragEndEvent) => {
    const id = String(e.active.id);
    const board = live.current;
    if (board) spoken.current = speak(board, id);
    finishDrag(id);
    if (!e.over || !board) return;
    const pos = findCard(board, id);
    if (pos) void commitMove(id, pos.col, pos.index);
  };

  const announcements: Announcements = {
    onDragStart: () =>
      spoken.current
        ? m.announce.grab(spoken.current.name, spoken.current.status, spoken.current.index + 1)
        : undefined,
    onDragOver: ({ over }) => {
      const s = spoken.current;
      if (!over || !s?.moved) return undefined;
      s.moved = false;
      return m.announce.move(s.status, s.index + 1);
    },
    onDragEnd: ({ over }) =>
      over && spoken.current
        ? m.announce.drop(spoken.current.status, spoken.current.index + 1)
        : m.announce.cancel,
    onDragCancel: () => m.announce.cancel,
  };

  // スマートフォンではセンサーを付けない（ドラッグ・並べ替えは出さない）
  const keyboardCoordinates = useMemo(
    // eslint-disable-next-line react-hooks/refs -- 座標の関数は、ドラッグ中のキー操作のときに初めて ref を読む（描画中には読まない）
    () => createKeyboardCoordinates(() => live.current ?? []),
    [],
  );
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 6 } });
  // キーで動かすときのスクロールは即時にする（滑らかなスクロールを待つと、速く押したキーを取りこぼす。BUG-008 K1）
  const keyboard = useSensor(KeyboardSensor, {
    coordinateGetter: keyboardCoordinates,
    scrollBehavior: 'auto',
  });
  const sensors = useSensors(pointer, keyboard);
  const noSensors = useSensors();

  const jump = (colIndex: number) => {
    const el = boardRef.current?.querySelectorAll<HTMLElement>('[data-column]')[colIndex];
    el?.scrollIntoView?.({ inline: 'start', block: 'nearest' });
  };

  const reload = () => {
    setConflict(null);
    void invalidateTaskViews(queryClient);
  };

  // ---- 表示 ----
  const header = (
    <>
      <Group justify="space-between" align="flex-start" mb="md">
        <PageHeading title={m.title} />
        <Group gap="sm">
          <Button
            variant="default"
            onClick={() => void invalidateTaskViews(queryClient)}
            loading={query.isFetching && !query.isPending}
            loaderProps={{ size: 'xs' }}
          >
            {query.isFetching && !query.isPending ? tm.refreshing : tm.refresh}
          </Button>
          {writableRole ? (
            <Button
              onClick={() =>
                create({
                  projectId: filters.projects.length === 1 ? filters.projects[0] : undefined,
                })
              }
            >
              {m.create}
            </Button>
          ) : null}
        </Group>
      </Group>
      <FilterBar filters={filters} params={params} setParams={setParams} withStatus={false} />
      <FilterLoadNotice failed={failed} onRetry={retry} />
    </>
  );

  if (rangeInvalid && !query.data) {
    // 期間の指定が誤りのときは取得を始めない。骨組みを出し続けず、直せば出ることを案内する（RV3-014）
    return (
      <section data-scr="SCR-07">
        {header}
        <Text role="status" mt="md">
          {tm.filter.rangeHint}
        </Text>
      </section>
    );
  }
  if (query.isPending && !query.data) {
    return (
      <section data-scr="SCR-07">
        {header}
        <div role="status" aria-busy="true" aria-label={m.loading} className="kanban-board">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="kanban-col">
              <Skeleton height={28} m="xs" />
              {Array.from({ length: 3 }, (_, j) => (
                <Skeleton key={j} height={120} m="xs" />
              ))}
            </div>
          ))}
        </div>
      </section>
    );
  }
  if (query.isError && !query.data) {
    return (
      <section data-scr="SCR-07">
        {header}
        <LoadErrorCard
          message={m.loadFailed}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      </section>
    );
  }

  const shownTotal = shown.reduce((n, c) => n + c.cards.length, 0);
  const allTotal = own ? (allCount.data ?? shownTotal) : shownTotal;
  const activeCard = activeId
    ? shown.flatMap((c) => c.cards).find((c) => c.id === activeId)
    : undefined;
  const activeCol = activeId ? findCard(shown, activeId)?.col : undefined;

  return (
    <section data-scr="SCR-07">
      {header}
      <Text role="status" aria-live="polite" mb="xs">
        {m.counts(shownTotal, allTotal)}
      </Text>
      <div className="visually-hidden" role="status" aria-live="polite">
        {highlight.announcement}
      </div>
      {shownTotal === 0 ? (
        <Text mt="md" role="status">
          {own ? m.emptyFiltered : m.empty}
        </Text>
      ) : null}

      {columns.length >= 6 || phone ? (
        <nav aria-label={m.jump} className="kanban-jump">
          <Group gap="xs" wrap="nowrap" style={{ overflowX: 'auto' }}>
            {columns.map((c, i) => (
              <Button
                key={c.status.id}
                size="compact-sm"
                variant="default"
                aria-label={m.jumpTo(c.status.name, shown[i]?.cards.length ?? 0)}
                onClick={() => jump(i)}
              >
                {c.status.name} {shown[i]?.cards.length ?? 0}
              </Button>
            ))}
          </Group>
        </nav>
      ) : null}

      <DndContext
        sensors={dragEnabled ? sensors : noSensors}
        collisionDetection={closestCorners}
        autoScroll
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        accessibility={{
          announcements,
          screenReaderInstructions: { draggable: m.instructions },
        }}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => finishDrag(activeId ?? undefined)}
      >
        <div ref={boardRef} className={phone ? 'kanban-board kanban-snap' : 'kanban-board'}>
          {shown.map((col, ci) => {
            const color = colorOf(ci);
            const first = ci === 0;
            const last = ci === shown.length - 1;
            return (
              <ColumnShell
                key={col.status.id}
                col={col}
                ariaLabel={m.columnLabel(col.status.name, col.cards.length)}
              >
                <h2>
                  <span
                    className="color-swatch"
                    style={{ background: color.tag }}
                    aria-hidden="true"
                  />
                  {col.status.isDone ? <span aria-hidden="true">✓</span> : null}
                  <bdi>{col.status.name}</bdi>
                  <span>（{col.cards.length}）</span>
                  {writableRole ? (
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      ml="auto"
                      aria-label={m.addTo(col.status.name)}
                      onClick={() =>
                        create({
                          statusId: col.status.id,
                          projectId:
                            filters.projects.length === 1 ? filters.projects[0] : undefined,
                        })
                      }
                    >
                      ＋
                    </Button>
                  ) : null}
                </h2>
                {col.cards.length === 0 ? (
                  <ul className="kanban-cards kanban-cards-empty">
                    <li className="kanban-empty">{m.columnEmpty}</li>
                  </ul>
                ) : (
                  <VirtualCards
                    cards={col.cards}
                    confirmedCount={columns[ci]?.cards.length ?? 0}
                    dragging={activeId !== null}
                    activeId={activeId}
                    followActive={kbDrag}
                    recent={recent}
                    onFocusCard={onFocusCard}
                    renderCard={(card, i, slot) => {
                      const due = dueOf(card.plannedEndDate, today, soonDays, col.status.isDone);
                      const movable = canMove(card) && !busyIds.has(card.id);
                      const archived = isArchivedProject(card.project);
                      const prev = shown[ci - 1]?.status.name ?? '';
                      const nextName = shown[ci + 1]?.status.name ?? '';
                      const archivedReason = archived ? m.archivedReason : undefined;
                      // アーカイブ中のカードだけ、無効の理由を読み上げにも結ぶ（UI-011。先頭・末尾の無効はそのまま）
                      const reasonId = archived ? `kcard-reason-${card.id}` : undefined;
                      return (
                        <SortableCard
                          key={card.id}
                          slot={slot}
                          id={card.id}
                          draggable={dragEnabled && movable}
                          focusable={dragEnabled && canMove(card)}
                          color={color}
                          className={[
                            due ? (due.kind === 'overdue' ? 'card-overdue' : 'card-soon') : '',
                            highlight.ids.has(card.id) ? 'card-changed' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          ariaLabel={m.cardLabel(card.name, col.status.name, card.project.name)}
                        >
                          <CardBody card={card} color={color} today={today} due={due} />
                          <div className="kanban-actions">
                            {reasonId ? (
                              <span id={reasonId} className="visually-hidden">
                                {m.archivedReason}
                              </span>
                            ) : null}
                            {writableRole ? (
                              <CardButton
                                variant="default"
                                large={phone}
                                aria-label={m.back(card.name, prev)}
                                disabled={first || !movable}
                                title={archivedReason}
                                aria-describedby={reasonId}
                                onClick={() => stepColumn(card, -1)}
                              >
                                ◀
                              </CardButton>
                            ) : null}
                            <CardButton
                              variant="subtle"
                              large={phone}
                              aria-label={`${writableRole ? m.edit : m.detail}：${card.name}`}
                              onClick={() => open(card.id)}
                            >
                              {writableRole ? m.edit : m.detail}
                            </CardButton>
                            {writableRole ? (
                              <CardButton
                                variant="default"
                                large={phone}
                                aria-label={m.forward(card.name, nextName)}
                                disabled={last || !movable}
                                title={archivedReason}
                                aria-describedby={reasonId}
                                onClick={() => stepColumn(card, 1)}
                              >
                                ▶
                              </CardButton>
                            ) : null}
                            {writableRole ? (
                              <CardMoreMenu
                                ariaLabel={m.more(card.name)}
                                large={phone}
                                disabled={!movable}
                                onMenuOpenChange={slot.onMenuOpenChange}
                                items={() => [
                                  { label: m.pickStatus, onClick: () => setPicker(card) },
                                  ...(!phone
                                    ? [
                                        {
                                          label: m.toTop,
                                          disabled: i === 0,
                                          onClick: () => moveWithin(card, 'top'),
                                        },
                                        {
                                          label: m.up,
                                          disabled: i === 0,
                                          onClick: () => moveWithin(card, 'up'),
                                        },
                                        {
                                          label: m.down,
                                          disabled: i === col.cards.length - 1,
                                          onClick: () => moveWithin(card, 'down'),
                                        },
                                        {
                                          label: m.toBottom,
                                          disabled: i === col.cards.length - 1,
                                          onClick: () => moveWithin(card, 'bottom'),
                                        },
                                      ]
                                    : []),
                                ]}
                              />
                            ) : null}
                          </div>
                        </SortableCard>
                      );
                    }}
                  />
                )}
              </ColumnShell>
            );
          })}
        </div>
        <DragOverlay>
          {activeCard && activeCol !== undefined ? (
            <div
              className="kanban-card card-overlay"
              style={{ background: colorOf(activeCol).bg }}
              aria-hidden="true"
            >
              <CardBody
                card={activeCard}
                color={colorOf(activeCol)}
                today={today}
                due={dueOf(
                  activeCard.plannedEndDate,
                  today,
                  soonDays,
                  shown[activeCol]?.status.isDone ?? false,
                )}
              />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <AppModal
        opened={picker !== null}
        onClose={() => setPicker(null)}
        title={tm.menu.title}
        centered
      >
        <ul className="plain-list">
          {columns.map((c, i) => {
            const card = picker;
            const isCurrent = card ? findCard(columns, card.id)?.col === i : false;
            return (
              <li key={c.status.id}>
                <Button
                  variant="subtle"
                  fullWidth
                  justify="flex-start"
                  size="md"
                  onClick={() => {
                    setPicker(null);
                    if (card && !isCurrent) void commitMove(card.id, i, c.cards.length);
                  }}
                >
                  <StatusChoice
                    status={{ ...c.status, version: 0 }}
                    current={isCurrent}
                    color={colorOf(i)}
                  />
                </Button>
              </li>
            );
          })}
        </ul>
      </AppModal>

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

/** 列（置き場）。空の列・列の末尾へ置けるように、列全体を droppable にする */
function ColumnShell({
  col,
  ariaLabel,
  children,
}: {
  col: KanbanColumn;
  ariaLabel: string;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: columnDroppableId(col.status.id) });
  return (
    <section
      ref={setNodeRef}
      className={isOver ? 'kanban-col drag-over' : 'kanban-col'}
      aria-label={ariaLabel}
      data-column={col.status.id}
      data-card-count={col.cards.length}
    >
      {children}
    </section>
  );
}

/**
 * カード1枚（つかめる要素）。`draggable` でないカード（権限なし・アーカイブ中・実行中）は、つかめない。
 * 一覧の構造（listitem）を保つため、dnd-kit の `role`・`aria-pressed` は付けず、操作の案内
 * （`aria-describedby`）と `aria-roledescription` だけを使う。
 */
function SortableCard({
  slot,
  id,
  draggable,
  focusable,
  color,
  className,
  ariaLabel,
  children,
}: {
  slot: CardSlot;
  id: string;
  draggable: boolean;
  focusable: boolean;
  color: Color;
  className: string;
  ariaLabel: string;
  children: ReactNode;
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled: !draggable });
  const { measure } = slot;
  const ref = useCallback(
    (el: HTMLLIElement | null) => {
      setNodeRef(el);
      setActivatorNodeRef(el);
      measure(el);
    },
    [setNodeRef, setActivatorNodeRef, measure],
  );
  const style: CSSProperties = {
    top: slot.top,
    background: color.bg,
    transform: CSS.Transform.toString(transform),
    transition,
  };
  return (
    <li
      ref={ref}
      data-index={slot.index}
      aria-setsize={slot.setSize}
      aria-posinset={slot.index + 1}
      className={['kanban-card', className, isDragging ? 'card-dragging' : '']
        .filter(Boolean)
        .join(' ')}
      style={style}
      data-card-id={id}
      aria-label={ariaLabel}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={focusable ? 0 : undefined}
      aria-roledescription={draggable ? attributes['aria-roledescription'] : undefined}
      aria-describedby={draggable ? attributes['aria-describedby'] : undefined}
      {...(draggable ? listeners : {})}
    >
      {children}
    </li>
  );
}

/** カードの中身（ドラッグ中の見た目〔DragOverlay〕と共通） */
function CardBody({
  card,
  color,
  today,
  due,
}: {
  card: KanbanCard;
  color: Color;
  today: string;
  due: ReturnType<typeof dueOf>;
}) {
  return (
    <>
      <div>
        {card.category ? (
          <span
            className="status-badge"
            style={{
              background: color.tag,
              color: color.tagInk,
              padding: '0 6px',
              borderRadius: 4,
            }}
          >
            <bdi>{card.category.name}</bdi>
          </span>
        ) : (
          '—'
        )}{' '}
        <strong>
          <bdi>{card.project.name}</bdi>
        </strong>
      </div>
      <div>
        <bdi>{card.name}</bdi>
      </div>
      <DueBadge due={due} />
      <dl>
        <div>
          <dt>{m.labels.endDate}</dt>
          <dd>{formatShortDate(card.plannedEndDate, today)}</dd>
        </div>
        <div>
          <dt>{m.labels.plannedHours}</dt>
          <dd>{formatHours(card.plannedHours)}</dd>
        </div>
        <div>
          <dt>{m.labels.plannedAssignee}</dt>
          <dd>
            <UserName user={card.plannedAssignee} />
          </dd>
        </div>
        <div>
          <dt>{m.labels.actualAssignee}</dt>
          <dd>
            <UserName user={card.actualAssignee} />
          </dd>
        </div>
        <div>
          <dt>{m.labels.actualHours}</dt>
          <dd>{formatHours(card.actualHours)}</dd>
        </div>
        <div>
          <dt>{m.labels.variance}</dt>
          <dd>
            <Variance value={card.hoursVariance} />
          </dd>
        </div>
      </dl>
      <Group gap="xs" wrap="nowrap">
        <Text size="xs" component="span">
          {m.labels.progress} {card.progress}%
        </Text>
        <Progress value={card.progress} aria-hidden="true" style={{ flex: 1 }} />
      </Group>
    </>
  );
}
