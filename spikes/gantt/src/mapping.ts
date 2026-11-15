import type { ITask } from '@svar-ui/react-gantt';
import { addDays, kindOf, type Dataset, type TaskRow } from './data';

// 開始日未設定の菱形の「左へ伸びる点線」は約2日分（設計 7.8.3）
export const START_UNSET_SPAN = 2;

export function barType(t: TaskRow): string {
  const k = kindOf(t);
  const su = !t.start && t.end;
  if (su) return k === 'overdue' ? 'su-overdue' : k === 'soon' ? 'su-soon' : 'su';
  return k === 'overdue' ? 'overdue' : k === 'soon' ? 'soon' : k === 'done' ? 'done' : 'task';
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

const PID = (id: number) => 1_000_000 + id;
const PRID = (id: number) => 2_000_000 + id;

export interface Mapped {
  tasks: ITask[];
  undated: TaskRow[];
}

/** 工程（見出し）→ タスクの木。日付なしのタスクは日程に出さない。 */
export function toGanttTasks(
  ds: Dataset,
  opts: { hideDone: boolean; collapsed?: Set<number> },
): Mapped {
  const undated: TaskRow[] = [];
  const dated = new Map<string, TaskRow[]>();
  for (const t of ds.tasks) {
    if (opts.hideDone && t.status === 'done') continue;
    if (!t.end) {
      undated.push(t);
      continue;
    }
    const key = `${t.projectId}:${t.processId ?? 0}`;
    (dated.get(key) ?? dated.set(key, []).get(key)!).push(t);
  }
  const out: ITask[] = [];
  const multi = ds.projects.length > 1;
  for (const p of ds.projects) {
    const procs = [
      ...ds.processes
        .filter((x) => x.projectId === p.id)
        .map((x) => ({ id: x.id as number | null, name: x.name })),
      { id: null, name: '（工程なし）' },
    ];
    const projectRows: ITask[] = [];
    let pmin: Date | null = null;
    let pmax: Date | null = null;
    for (const pr of procs) {
      const list = (dated.get(`${p.id}:${pr.id ?? 0}`) ?? []).sort(
        (a, b) =>
          (a.start ?? a.end!).getTime() - (b.start ?? b.end!).getTime() ||
          a.end!.getTime() - b.end!.getTime() ||
          a.id - b.id,
      );
      if (list.length === 0) continue;
      let min = list[0]!.start ?? addDays(list[0]!.end!, -START_UNSET_SPAN);
      let max = list[0]!.end!;
      const rows: ITask[] = list.map((t) => {
        const s = t.start ?? addDays(t.end!, -START_UNSET_SPAN);
        if (s < min) min = s;
        if (t.end! > max) max = t.end!;
        return {
          id: t.id,
          text: t.name,
          // 終了日は「その日の終わり」まで棒を伸ばす（設計：予定終了日の終わり）
          start: s,
          end: addDays(t.end!, 1),
          progress: t.progress,
          type: barType(t),
          parent: multi ? PRID(pr.id ?? p.id * 100 + 99) : PRID(pr.id ?? p.id * 100 + 99),
          assignee: t.assignee,
          status: t.status,
          startUnset: !t.start,
        } as ITask;
      });
      const procId = PRID(pr.id ?? p.id * 100 + 99);
      projectRows.push(
        {
          id: procId,
          text: pr.name,
          start: min,
          end: addDays(max, 1),
          type: 'summary',
          open: true,
          parent: multi ? PID(p.id) : 0,
        } as ITask,
        ...rows,
      );
      if (!pmin || min < pmin) pmin = min;
      if (!pmax || max > pmax) pmax = max;
    }
    if (projectRows.length === 0) continue;
    if (multi)
      out.push({
        id: PID(p.id),
        text: p.name,
        start: pmin!,
        end: addDays(pmax!, 1),
        type: 'summary',
        open: true,
      } as ITask);
    out.push(...projectRows);
  }
  // 工程の見出しは parent=0（単独プロジェクト）。parent の補正
  for (const t of out) if (!multi && t.type === 'summary') t.parent = 0;
  return { tasks: out, undated };
}
