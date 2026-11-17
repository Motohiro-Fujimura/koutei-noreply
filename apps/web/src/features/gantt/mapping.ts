import type { ITask } from '@svar-ui/react-gantt';
import { dueState } from '../../shared';
import type { GanttItem, GanttProcess } from './types';

/** 開始日未設定の菱形の「左へ伸びる点線」は約2日分（設計 7.8.3） */
export const START_UNSET_SPAN = 2;

const DAY = 86_400_000;

/** `yyyy-mm-dd` を、端末の暦の0時の Date にする（部品は端末の暦で日を数える） */
export function parseDate(value: string): Date {
  const [y = 1970, m = 1, d = 1] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function formatDate(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** 暦の日数の差（端末の暦で数える） */
export function diffDays(a: Date, b: Date): number {
  return Math.round(
    (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) -
      Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) /
      DAY,
  );
}

export type BarKind = 'normal' | 'overdue' | 'soon' | 'done';

export function barKind(
  item: Pick<GanttItem, 'plannedEndDate' | 'status'>,
  today: string,
  dueSoonDays: number,
): BarKind {
  if (item.status.isDone) return 'done';
  const due = dueState({
    plannedEndDate: item.plannedEndDate,
    isDone: item.status.isDone,
    today,
    dueSoonDays,
  });
  return due ?? 'normal';
}

/** 棒の種別（独自のタスク種別。見た目は CSS）。開始日未設定は `su` 系 */
export function barType(
  item: Pick<GanttItem, 'plannedStartDate' | 'plannedEndDate' | 'status'>,
  today: string,
  dueSoonDays: number,
): string {
  const k = barKind(item, today, dueSoonDays);
  if (item.plannedStartDate === null && item.plannedEndDate !== null) {
    return k === 'overdue' ? 'su-overdue' : k === 'soon' ? 'su-soon' : 'su';
  }
  return k === 'normal' ? 'task' : k;
}

export const TASK_TYPES = [
  { id: 'task', label: 'タスク' },
  { id: 'summary', label: '見出し' },
  { id: 'milestone', label: 'マイルストーン' },
  { id: 'overdue', label: '期限切れ' },
  { id: 'soon', label: '期限間近' },
  { id: 'done', label: '完了' },
  { id: 'su', label: '開始日未設定' },
  { id: 'su-overdue', label: '開始日未設定（期限切れ）' },
  { id: 'su-soon', label: '開始日未設定（期限間近）' },
];

export interface Committed {
  /** 開始日未設定は null。終了はその日を含む */
  start: Date | null;
  end: Date;
}

export interface GanttMapped {
  tasks: ITask[];
  /** 日付未設定（予定終了日が空）のタスク。日程には出さず、下の欄に出す（設計 7.8.3） */
  undated: GanttItem[];
  /** 日程に出したタスクの、保存済みの日付。キーボード・競合の戻しに使う */
  committed: Map<string, Committed>;
  projectCount: number;
}

export const projectRowId = (projectId: string) => `p:${projectId}`;
export const processRowId = (projectId: string, processId: string | null) =>
  processId === null ? `r:none:${projectId}` : `r:${processId}`;
export const isSummaryId = (id: string | number) => /^[pr]:/.test(String(id));

export interface MapOptions {
  today: string;
  dueSoonDays: number;
  hideDone: boolean;
  /** 状態の色（棒の色。`#rrggbb`） */
  tagOf: (statusId: string) => string;
  noProcessLabel: string;
  /** そのプロジェクトがアーカイブ中か（#42 の `projectIsArchived` がなければ #19 から。RV4-007） */
  isArchived?: (projectId: string) => boolean;
  /** 利用者が畳んだ見出し行（データの差し替えで開き直さない。RV4-016） */
  isCollapsed?: (rowId: string) => boolean;
}

/** アーカイブ中か：#42 の `projectIsArchived`、または #19 から判定した `isArchived` */
const archivedOf = (t: GanttItem, opts: MapOptions): boolean =>
  t.projectIsArchived || (opts.isArchived?.(t.projectId) ?? false);

/**
 * ガント用のタスクに並べ替える（設計 7.8.2）。プロジェクト（複数のとき）→ 工程（設定の並び順）→ タスク
 * （予定開始日 → 予定終了日 → 受け取った順）。「（工程なし）」は各プロジェクトの末尾。
 * 終了日は「その日の終わり」まで棒を伸ばす（部品の終了＝翌日の始まり）。
 */
export function toGanttTasks(
  items: readonly GanttItem[],
  processes: readonly GanttProcess[],
  opts: MapOptions,
): GanttMapped {
  const undated: GanttItem[] = [];
  const committed = new Map<string, Committed>();
  const projects: { id: string; name: string }[] = [];
  const byProject = new Map<string, GanttItem[]>();

  for (const it of items) {
    if (opts.hideDone && it.status.isDone) continue;
    if (!byProject.has(it.projectId)) {
      byProject.set(it.projectId, []);
      projects.push({ id: it.projectId, name: it.projectName });
    }
    if (it.plannedEndDate === null) {
      undated.push(it);
      continue;
    }
    byProject.get(it.projectId)?.push(it);
  }

  const multi = projects.length > 1;
  const out: ITask[] = [];
  for (const p of projects) {
    const list = byProject.get(p.id) ?? [];
    const procs: { id: string | null; name: string }[] = processes
      .filter((x) => x.projectId === p.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((x) => ({ id: x.id, name: x.name }));
    procs.push({ id: null, name: opts.noProcessLabel });

    const rows: ITask[] = [];
    let pmin: Date | null = null;
    let pmax: Date | null = null;
    for (const pr of procs) {
      const group = list
        .map((t, order) => ({ t, order }))
        .filter((x) => (x.t.processId ?? null) === pr.id)
        // 予定開始日（空は末尾。設計 7.8.2・API #42）→ 予定終了日 → 受け取った順（RV4-015）
        .sort(
          (a, b) =>
            Number(a.t.plannedStartDate === null) - Number(b.t.plannedStartDate === null) ||
            (a.t.plannedStartDate ?? '').localeCompare(b.t.plannedStartDate ?? '') ||
            (a.t.plannedEndDate ?? '').localeCompare(b.t.plannedEndDate ?? '') ||
            a.order - b.order,
        )
        .map((x) => x.t);
      if (group.length === 0) continue;
      const rowId = processRowId(p.id, pr.id);
      let min: Date | null = null;
      let max: Date | null = null;
      const children: ITask[] = group.map((t) => {
        const end = parseDate(t.plannedEndDate ?? '');
        let startDate = t.plannedStartDate === null ? null : parseDate(t.plannedStartDate);
        if (startDate && startDate > end) startDate = end; // 日付の前後がおかしいデータでも棒を壊さない
        const start = startDate ?? addDays(end, -START_UNSET_SPAN);
        if (!min || start < min) min = start;
        if (!max || end > max) max = end;
        committed.set(t.id, { start: startDate, end });
        return {
          id: t.id,
          text: t.name,
          start,
          end: addDays(end, 1),
          progress: t.progress,
          type: barType(t, opts.today, opts.dueSoonDays),
          parent: rowId,
          assignee: t.plannedAssignee?.displayName ?? '',
          statusName: t.status.name,
          statusId: t.status.id,
          isDone: t.status.isDone,
          tag: opts.tagOf(t.status.id),
          startUnset: startDate === null,
          projectId: t.projectId,
          archived: archivedOf(t, opts),
        };
      });
      if (!min || !max) continue;
      rows.push(
        {
          id: rowId,
          text: pr.name,
          start: min,
          end: addDays(max, 1),
          type: 'summary',
          open: !opts.isCollapsed?.(rowId),
          parent: multi ? projectRowId(p.id) : 0,
        },
        ...children,
      );
      if (!pmin || min < pmin) pmin = min;
      if (!pmax || max > pmax) pmax = max;
    }
    if (rows.length === 0 || !pmin || !pmax) continue;
    if (multi) {
      out.push({
        id: projectRowId(p.id),
        text: p.name,
        start: pmin,
        end: addDays(pmax, 1),
        type: 'summary',
        open: !opts.isCollapsed?.(projectRowId(p.id)),
      });
    }
    out.push(...rows);
  }
  return {
    tasks: out,
    undated: sortUndated(undated, projects, processes),
    committed,
    projectCount: projects.length,
  };
}

/**
 * 棒の操作の結果（部品の開始・終了）を、保存する日付にする。終了は部品では翌日の始まりなので1日戻す。
 * 開始が終了以後になった場合は、部品と同じく「終了＝開始の翌日の始まり」（＝予定終了日は開始日と同じ日）に補正する
 * （設計 7.8.5・ADR-008）。`corrected` は補正したか。
 */
export function fromBarRange(
  start: Date,
  endExclusive: Date,
): { start: Date; end: Date; corrected: boolean } {
  if (start >= endExclusive) return { start, end: start, corrected: true };
  return { start, end: addDays(endExclusive, -1), corrected: false };
}

/** 部品の終了（翌日の始まり）に直す */
export const toBarEnd = (endInclusive: Date): Date => addDays(endInclusive, 1);

/** 「12/03」（設計 7.8.3・7.8.5 の例のとおり、月・日を2桁にする。RV4-014） */
export const fmtMD = (d: Date): string =>
  `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;

/** 名札・読み上げ用の日付の範囲 `12/03〜12/07（5日間）` */
export function rangeLabel(start: Date, end: Date): string {
  return `${fmtMD(start)}〜${fmtMD(end)}（${diffDays(start, end) + 1}日間）`;
}

/** 応答の中の登録順の順位（#42 の `order`。0 始まり。SEC-095） */
const orderOf = (t: GanttItem): number => t.order;

/**
 * 「日付未設定」欄の並び：プロジェクト（受け取った順）→ 工程（設定の並び順。工程なしは末尾）→ 登録順（#42 の order。
 * 設計 7.8.2・API #42。RV4-005）。同じ工程の中は、API が返した順（登録順）を保つ。
 */
export function sortUndated(
  undated: readonly GanttItem[],
  projects: readonly { id: string }[],
  processes: readonly GanttProcess[],
): GanttItem[] {
  const projectIndex = new Map(projects.map((p, i) => [p.id, i]));
  const processIndex = new Map(
    [...processes].sort((a, b) => a.sortOrder - b.sortOrder).map((p, i) => [p.id, i]),
  );
  return undated
    .map((t, order) => ({ t, order }))
    .sort(
      (a, b) =>
        (projectIndex.get(a.t.projectId) ?? 0) - (projectIndex.get(b.t.projectId) ?? 0) ||
        (a.t.processId === null
          ? Number.MAX_SAFE_INTEGER
          : (processIndex.get(a.t.processId) ?? 0)) -
          (b.t.processId === null
            ? Number.MAX_SAFE_INTEGER
            : (processIndex.get(b.t.processId) ?? 0)) ||
        orderOf(a.t) - orderOf(b.t) ||
        a.order - b.order,
    )
    .map((x) => x.t);
}
