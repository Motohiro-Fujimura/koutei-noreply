import { describe, expect, it } from 'vitest';
import { addDays, generate, kindOf, TODAY, type Dataset, type TaskRow } from './data';
import { barType, toGanttTasks } from './mapping';

const base = (o: Partial<TaskRow>): TaskRow => ({
  id: 1,
  name: 'x',
  projectId: 1,
  processId: 101,
  start: addDays(TODAY, 1),
  end: addDays(TODAY, 10),
  progress: 0,
  status: 'todo',
  assignee: 'A',
  ...o,
});
const ds = (tasks: TaskRow[], projects = 1): Dataset => ({
  projects: Array.from({ length: projects }, (_, i) => ({ id: i + 1, name: `P${i + 1}` })),
  processes: Array.from({ length: projects }, (_, i) => [
    { id: (i + 1) * 100 + 1, projectId: i + 1, name: '要件定義' },
    { id: (i + 1) * 100 + 2, projectId: i + 1, name: '設計' },
  ]).flat(),
  tasks,
});

describe('REQ-035/036/039 の表示区分', () => {
  it('期限切れ・期限間近・完了・開始日未設定・日付未設定を区別する', () => {
    expect(kindOf(base({ end: addDays(TODAY, -1) }))).toBe('overdue');
    expect(kindOf(base({ end: addDays(TODAY, 2) }))).toBe('soon');
    expect(kindOf(base({ status: 'done', end: addDays(TODAY, -5) }))).toBe('done');
    expect(kindOf(base({ start: null }))).toBe('startunset');
    expect(kindOf(base({ start: null, end: null }))).toBe('nodate');
    expect(barType(base({ start: null, end: addDays(TODAY, -1) }))).toBe('su-overdue');
  });
});

describe('行のまとまり（設計 7.8.2）', () => {
  it('プロジェクト（複数時）→工程→タスクの木にし、日付なしは日程に出さない', () => {
    const m = toGanttTasks(
      ds(
        [
          base({ id: 1 }),
          base({ id: 2, processId: null }),
          base({ id: 3, start: null, end: null }),
        ],
        2,
      ),
      { hideDone: false },
    );
    expect(m.undated.map((t) => t.id)).toEqual([3]);
    const proj = m.tasks.filter((t) => Number(t.id) >= 1_000_000 && Number(t.id) < 2_000_000);
    expect(proj).toHaveLength(1); // タスクがあるプロジェクトだけ
    const noProc = m.tasks.find((t) => t.text === '（工程なし）');
    expect(noProc).toBeDefined();
    expect(m.tasks.findIndex((t) => t.id === 1)).toBeLessThan(m.tasks.indexOf(noProc!)); // 工程なしは末尾
  });
  it('プロジェクトが1つだけのときはプロジェクト行を出さない', () => {
    const m = toGanttTasks(ds([base({ id: 1 })], 1), { hideDone: false });
    expect(m.tasks.some((t) => t.text === 'P1')).toBe(false);
  });
  it('開始日未設定は終了日の約2日前を仮の開始にし、終了日の終わりまで伸ばす', () => {
    const end = addDays(TODAY, 5);
    const t = toGanttTasks(ds([base({ id: 7, start: null, end })]), { hideDone: false }).tasks.find(
      (x) => x.id === 7,
    )!;
    expect(t.type).toBe('su');
    expect(t.start).toEqual(addDays(end, -2));
    expect(t.end).toEqual(addDays(end, 1));
  });
  it('完了を隠す', () => {
    const m = toGanttTasks(ds([base({ id: 1, status: 'done' }), base({ id: 2 })]), {
      hideDone: true,
    });
    expect(m.tasks.some((t) => t.id === 1)).toBe(false);
    expect(m.tasks.some((t) => t.id === 2)).toBe(true);
  });
});

describe('合成データ', () => {
  it('300件を作れ、各区分が含まれる', () => {
    const d = generate(300);
    expect(d.tasks).toHaveLength(300);
    const kinds = new Set(d.tasks.map(kindOf));
    for (const k of ['normal', 'overdue', 'soon', 'done', 'startunset', 'nodate'])
      expect(kinds.has(k as never)).toBe(true);
  });
});
