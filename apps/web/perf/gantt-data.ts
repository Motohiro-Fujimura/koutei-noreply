import type { GanttItem, GanttProcess } from '../src/features/gantt/types';

/**
 * 性能の計測用の合成データ（試作 spikes/gantt/src/data.ts と同じ分布）。プロジェクト × 工程 × タスク。
 * 区分：約10%が日付なし、約8%が開始日未設定、約20%が完了、ほかは期限切れ・期限間近・通常が混ざる。
 */
export const PERF_TODAY = '2026-11-15';
export const PERF_DUE_SOON_DAYS = 3;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const PROCESS_NAMES = ['要件定義', '基本設計', '詳細設計', '製造', 'テスト', 'リリース'];
const ASSIGNEES = ['担当者A', '担当者B', '担当者C', '担当者D', '担当者E'];
const TODO = { id: 's-todo', name: '未対応', isDone: false };
const DOING = { id: 's-doing', name: '対応中', isDone: false };
const DONE = { id: 's-done', name: '完了', isDone: true };

function addDays(base: string, n: number): string {
  const [y = 0, m = 1, d = 1] = base.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function generate(
  taskCount: number,
  projectCount = 5,
  seed = 7,
): { items: GanttItem[]; processes: GanttProcess[] } {
  const r = rng(seed);
  const processes: GanttProcess[] = [];
  for (let p = 1; p <= projectCount; p++) {
    PROCESS_NAMES.forEach((name, i) =>
      processes.push({ id: `proc-${p}-${i + 1}`, projectId: `proj-${p}`, name, sortOrder: i + 1 }),
    );
  }
  const items: GanttItem[] = [];
  for (let i = 1; i <= taskCount; i++) {
    const p = 1 + Math.floor(r() * projectCount);
    const procs = processes.filter((x) => x.projectId === `proj-${p}`);
    const proc = r() > 0.1 ? procs[Math.floor(r() * procs.length)] : undefined;
    const startOff = Math.floor(r() * 150) - 50;
    const len = 1 + Math.floor(r() * 21);
    const roll = r();
    let start: string | null = addDays(PERF_TODAY, startOff);
    let end: string | null = addDays(start, len - 1);
    if (roll < 0.1) {
      start = null;
      end = null;
    } else if (roll < 0.18) {
      start = null;
    }
    const status = r() < 0.2 ? DONE : r() < 0.5 ? DOING : TODO;
    items.push({
      id: `task-${i}`,
      version: 1,
      projectId: `proj-${p}`,
      projectName: `プロジェクト${p}`,
      processId: proc?.id ?? null,
      name: `タスク${i} ${PROCESS_NAMES[i % 6]}の作業`,
      plannedStartDate: start,
      plannedEndDate: end,
      status,
      progress: status.isDone ? 100 : status.id === 's-doing' ? Math.floor(r() * 9) * 10 + 10 : 0,
      plannedAssignee: { id: `u-${i % 5}`, displayName: ASSIGNEES[i % 5] ?? '' },
      projectIsArchived: false,
      order: i,
    });
  }
  return { items, processes };
}
