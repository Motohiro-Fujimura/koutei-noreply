import { describe, expect, it } from 'vitest';
import { applyMove } from './kanbanOps';
import type { KanbanCard, KanbanColumn } from './types';

// [TC-018] 状態の任意遷移（REQ-018）：5 段階の全 20 通り（とくに「完了→対応中」「完了→未対応」）
const STATUSES = [
  { id: 's0', name: '未対応', isDone: false },
  { id: 's1', name: '対応中', isDone: false },
  { id: 's2', name: '対応済み', isDone: false },
  { id: 's3', name: '確認済み', isDone: false },
  { id: 's4', name: '完了', isDone: true },
];
const card = (id: string, progress: number): KanbanCard => ({
  id,
  version: 1,
  project: { id: 'p', name: 'P', isArchived: false },
  category: { id: 'c', name: 'C' },
  name: id,
  plannedEndDate: null,
  plannedAssignee: null,
  actualAssignee: null,
  plannedHours: null,
  actualHours: null,
  hoursVariance: null,
  progress,
});
// 各列に 1 枚（x<列番号>、進捗 30。完了列は 100）と、動かす対象以外の目印を置く
const board = (): KanbanColumn[] =>
  STATUSES.map((s, i) => ({
    status: { id: s.id, name: s.name, isDone: s.isDone, sortOrder: i + 1 },
    count: 1,
    cards: [card(`x${i}`, s.isDone ? 100 : 30)],
  }));

const PAIRS = STATUSES.flatMap((_, from) =>
  STATUSES.flatMap((__, to) => (from === to ? [] : [[from, to] as const])),
);

describe('状態の全遷移（TC-018）', () => {
  it('組み合わせは 5 × 4 = 20 通り', () => {
    expect(PAIRS).toHaveLength(20);
  });

  it.each(PAIRS)(
    '列 %i → 列 %i：移った先の末尾に置き、件数が合い、他の列は変わらない',
    (from, to) => {
      const b = board();
      const id = `x${from}`;
      const next = applyMove(b, id, to, 99);
      expect(next[to]?.cards.at(-1)?.id).toBe(id);
      expect(next[from]?.cards.some((c) => c.id === id)).toBe(false);
      expect(next.map((c) => c.count)).toEqual(
        b.map((c, i) => c.count + (i === to ? 1 : 0) - (i === from ? 1 : 0)),
      );
      for (const [i, c] of next.entries()) {
        if (i !== from && i !== to) expect(c).toEqual(b[i]);
      }
    },
  );

  it.each(PAIRS)(
    '列 %i → 列 %i：進捗率は完了扱いの列へ移したときだけ 100 になる（画面の先行表示）',
    (from, to) => {
      const next = applyMove(board(), `x${from}`, to, 0);
      const moved = next[to]?.cards.find((c) => c.id === `x${from}`);
      const before = from === 4 ? 100 : 30;
      // 完了→非完了では画面の先行表示は進捗率を変えない（サーバーの扱いは結合試験 TC-118 で確かめる）
      expect(moved?.progress).toBe(to === 4 ? 100 : before);
    },
  );
});
