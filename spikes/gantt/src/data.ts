// 合成データ。プロジェクト × 工程 × タスク（設計の前提規模：ガント300件）。
export type Status = 'todo' | 'doing' | 'done';
export type Kind = 'normal' | 'overdue' | 'soon' | 'done' | 'startunset' | 'nodate';

export interface TaskRow {
  id: number;
  name: string;
  projectId: number;
  processId: number | null; // null = 工程なし
  start: Date | null;
  end: Date | null;
  progress: number;
  status: Status;
  assignee: string;
}
export interface Project {
  id: number;
  name: string;
}
export interface Process {
  id: number;
  projectId: number;
  name: string;
}
export interface Dataset {
  projects: Project[];
  processes: Process[];
  tasks: TaskRow[];
}

// 試作の「今日」は固定（再現性のため）。
export const TODAY = new Date(2026, 10, 15);
export const SOON_DAYS = 3; // 期限間近日数（設定の既定を仮置き）
const DAY = 86_400_000;
export const addDays = (d: Date, n: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const PROCESS_NAMES = ['要件定義', '基本設計', '詳細設計', '製造', 'テスト', 'リリース'];
const ASSIGNEES = ['担当者A', '担当者B', '担当者C', '担当者D', '担当者E'];

export function generate(taskCount: number, projectCount = 5, seed = 7): Dataset {
  const r = rng(seed);
  const projects: Project[] = [];
  const processes: Process[] = [];
  for (let p = 1; p <= projectCount; p++) {
    projects.push({ id: p, name: `プロジェクト${p}` });
    PROCESS_NAMES.forEach((n, i) => processes.push({ id: p * 100 + i + 1, projectId: p, name: n }));
  }
  const tasks: TaskRow[] = [];
  for (let i = 1; i <= taskCount; i++) {
    const p = projects[Math.floor(r() * projectCount)]!;
    const procs = processes.filter((x) => x.projectId === p.id);
    const withProc = r() > 0.1;
    const proc = withProc ? procs[Math.floor(r() * procs.length)]! : null;
    const startOff = Math.floor(r() * 150) - 50;
    const len = 1 + Math.floor(r() * 21);
    const roll = r();
    let start: Date | null = addDays(TODAY, startOff);
    let end: Date | null = addDays(start, len - 1);
    if (roll < 0.1) {
      start = null;
      end = null; // 日付未設定
    } else if (roll < 0.18) {
      start = null; // 開始日未設定
    }
    const status: Status = r() < 0.2 ? 'done' : r() < 0.5 ? 'doing' : 'todo';
    tasks.push({
      id: i,
      name: `タスク${i} ${PROCESS_NAMES[i % 6]}の作業`,
      projectId: p.id,
      processId: proc ? proc.id : null,
      start,
      end,
      progress: status === 'done' ? 100 : status === 'doing' ? Math.floor(r() * 9) * 10 + 10 : 0,
      status,
      assignee: ASSIGNEES[i % 5]!,
    });
  }
  return { projects, processes, tasks };
}

export function kindOf(t: TaskRow): Kind {
  if (!t.end) return 'nodate';
  if (t.status === 'done') return 'done';
  if (!t.start)
    return t.end < TODAY
      ? 'overdue'
      : (t.end.getTime() - TODAY.getTime()) / DAY <= SOON_DAYS
        ? 'soon'
        : 'startunset';
  if (t.end < TODAY) return 'overdue';
  if ((t.end.getTime() - TODAY.getTime()) / DAY <= SOON_DAYS) return 'soon';
  return 'normal';
}
export const STATUS_LABEL: Record<Status, string> = {
  todo: '未対応',
  doing: '対応中',
  done: '完了',
};
