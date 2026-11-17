import { describe, expect, it } from 'vitest';
import { barLabel, stepRange } from './a11y';
import {
  addDays,
  barKind,
  barType,
  diffDays,
  formatDate,
  fromBarRange,
  parseDate,
  rangeLabel,
  START_UNSET_SPAN,
  toBarEnd,
  sortUndated,
  toGanttTasks,
  type MapOptions,
} from './mapping';
import type { GanttItem, GanttProcess } from './types';

const TODAY = '2026-11-15';
const OPTS: MapOptions = {
  today: TODAY,
  dueSoonDays: 3,
  hideDone: false,
  tagOf: (id) => `#${id}`,
  noProcessLabel: '（工程なし）',
};
const OPEN = { id: 's1', name: '対応中', isDone: false };
const DONE = { id: 's9', name: '完了', isDone: true };

function item(over: Partial<GanttItem> & { id: string }): GanttItem {
  return {
    version: 1,
    projectId: 'p1',
    projectName: 'プロジェクト1',
    processId: 'r1',
    name: 'タスク',
    plannedStartDate: '2026-11-20',
    plannedEndDate: '2026-11-25',
    status: OPEN,
    progress: 0,
    plannedAssignee: { id: 'u1', displayName: '担当者A' },
    projectIsArchived: false,
    order: 0,
    ...over,
  };
}
const PROCS: GanttProcess[] = [
  { id: 'r2', projectId: 'p1', name: '製造', sortOrder: 2 },
  { id: 'r1', projectId: 'p1', name: '設計', sortOrder: 1 },
  { id: 'r3', projectId: 'p2', name: '設計', sortOrder: 1 },
];

describe('REQ-035〜039 の表示の区分（設計 7.8.3）', () => {
  it('期限切れ・期限間近・完了・開始日未設定を区別する（日付は応答の today で判定）', () => {
    expect(barKind(item({ id: 'a', plannedEndDate: '2026-11-14' }), TODAY, 3)).toBe('overdue');
    expect(barKind(item({ id: 'a', plannedEndDate: '2026-11-18' }), TODAY, 3)).toBe('soon');
    expect(barKind(item({ id: 'a', plannedEndDate: '2026-11-19' }), TODAY, 3)).toBe('normal');
    expect(barKind(item({ id: 'a', status: DONE, plannedEndDate: '2026-11-01' }), TODAY, 3)).toBe(
      'done',
    );
    expect(
      barType(item({ id: 'a', plannedStartDate: null, plannedEndDate: '2026-11-14' }), TODAY, 3),
    ).toBe('su-overdue');
    expect(
      barType(item({ id: 'a', plannedStartDate: null, plannedEndDate: '2026-11-17' }), TODAY, 3),
    ).toBe('su-soon');
    expect(
      barType(item({ id: 'a', plannedStartDate: null, plannedEndDate: '2026-12-30' }), TODAY, 3),
    ).toBe('su');
    expect(barType(item({ id: 'a' }), TODAY, 3)).toBe('task');
  });
});

describe('行のまとまり（設計 7.8.2）', () => {
  it('プロジェクトが1つだけのときはプロジェクト行を出さず、工程は設定の並び順・工程なしは末尾', () => {
    const m = toGanttTasks(
      [
        item({ id: 'a', processId: 'r2' }),
        item({ id: 'b', processId: null }),
        item({ id: 'c', processId: 'r1' }),
      ],
      PROCS,
      OPTS,
    );
    expect(m.projectCount).toBe(1);
    expect(m.tasks.map((t) => t.id)).toEqual(['r:r1', 'c', 'r:r2', 'a', 'r:none:p1', 'b']);
    expect(m.tasks.find((t) => t.id === 'r:r1')?.parent).toBe(0);
  });

  it('複数のプロジェクトのときはプロジェクト行の下に工程が入る', () => {
    const m = toGanttTasks(
      [
        item({ id: 'a' }),
        item({ id: 'b', projectId: 'p2', projectName: 'プロジェクト2', processId: 'r3' }),
      ],
      PROCS,
      OPTS,
    );
    expect(m.projectCount).toBe(2);
    expect(m.tasks.filter((t) => String(t.id).startsWith('p:')).map((t) => t.text)).toEqual([
      'プロジェクト1',
      'プロジェクト2',
    ]);
    expect(m.tasks.find((t) => t.id === 'r:r1')?.parent).toBe('p:p1');
    expect(m.tasks.find((t) => t.id === 'a')?.parent).toBe('r:r1');
  });

  it('タスクは予定開始日 → 予定終了日 → 受け取った順に並ぶ', () => {
    const m = toGanttTasks(
      [
        item({ id: 'late', plannedStartDate: '2026-12-01', plannedEndDate: '2026-12-03' }),
        item({ id: 'x', plannedStartDate: '2026-11-20', plannedEndDate: '2026-11-30' }),
        item({ id: 'y', plannedStartDate: '2026-11-20', plannedEndDate: '2026-11-22' }),
        item({ id: 'z', plannedStartDate: '2026-11-20', plannedEndDate: '2026-11-22' }),
      ],
      PROCS,
      OPTS,
    );
    expect(m.tasks.filter((t) => t.parent === 'r:r1').map((t) => t.id)).toEqual([
      'y',
      'z',
      'x',
      'late',
    ]);
  });

  it('日付未設定（予定終了日が空）は日程に出さず、下の欄の対象にする', () => {
    const m = toGanttTasks(
      [
        item({ id: 'a' }),
        item({ id: 'b', plannedStartDate: null, plannedEndDate: null }),
        item({ id: 'c', plannedStartDate: '2026-11-20', plannedEndDate: null }),
      ],
      PROCS,
      OPTS,
    );
    expect(m.undated.map((t) => t.id)).toEqual(['b', 'c']);
    expect(m.tasks.some((t) => t.id === 'b' || t.id === 'c')).toBe(false);
    expect(m.committed.has('b')).toBe(false);
  });

  it('開始日未設定は終了日の約2日前を仮の開始にし、終了日の終わりまで伸ばす', () => {
    const m = toGanttTasks(
      [item({ id: 'a', plannedStartDate: null, plannedEndDate: '2026-11-25' })],
      PROCS,
      OPTS,
    );
    const t = m.tasks.find((x) => x.id === 'a');
    expect(t?.type).toBe('su');
    expect(t?.['startUnset']).toBe(true);
    expect(t?.start).toEqual(addDays(parseDate('2026-11-25'), -START_UNSET_SPAN));
    expect(t?.end).toEqual(parseDate('2026-11-26'));
    expect(m.committed.get('a')).toEqual({ start: null, end: parseDate('2026-11-25') });
  });

  it('予定終了日は「その日の終わり」まで（部品の終了は翌日の始まり）', () => {
    const m = toGanttTasks([item({ id: 'a' })], PROCS, OPTS);
    const t = m.tasks.find((x) => x.id === 'a');
    expect(t?.start).toEqual(parseDate('2026-11-20'));
    expect(t?.end).toEqual(parseDate('2026-11-26'));
  });

  it('完了を隠す', () => {
    const m = toGanttTasks([item({ id: 'a', status: DONE }), item({ id: 'b' })], PROCS, {
      ...OPTS,
      hideDone: true,
    });
    expect(m.tasks.some((t) => t.id === 'a')).toBe(false);
    expect(m.tasks.some((t) => t.id === 'b')).toBe(true);
  });

  it('状態の色・担当者・進捗率を棒に持たせる。タスク名は文字のまま（SEC-018）', () => {
    const name = '<img src=x onerror="alert(1)">';
    const m = toGanttTasks([item({ id: 'a', name, progress: 40 })], PROCS, OPTS);
    const t = m.tasks.find((x) => x.id === 'a');
    expect(t?.text).toBe(name);
    expect(t?.['tag']).toBe('#s1');
    expect(t?.['assignee']).toBe('担当者A');
    expect(t?.progress).toBe(40);
  });

  it('300件を変換できる', () => {
    const items = Array.from({ length: 300 }, (_, i) =>
      item({ id: `t${i}`, processId: i % 2 ? 'r1' : 'r2' }),
    );
    const m = toGanttTasks(items, PROCS, OPTS);
    expect(m.tasks.filter((t) => t.type !== 'summary')).toHaveLength(300);
  });
});

describe('日付の変換と開始＞終了の補正（設計 7.8.5・ADR-008）', () => {
  it('部品の終了（翌日の始まり）から、予定終了日（その日を含む）へ1日戻す', () => {
    const r = fromBarRange(parseDate('2026-12-03'), parseDate('2026-12-08'));
    expect(formatDate(r.start)).toBe('2026-12-03');
    expect(formatDate(r.end)).toBe('2026-12-07');
    expect(r.corrected).toBe(false);
    expect(toBarEnd(r.end)).toEqual(parseDate('2026-12-08'));
  });

  it('開始が終了以後になったら、終了を開始の翌日の始まりに補正する＝予定終了日は開始日と同じ日（1日間）', () => {
    // 部品の終了（翌日の始まり）が開始と同じ・前になった場合の補正後の値（試験で確かめる値。実装メモに記録）
    const r = fromBarRange(parseDate('2026-12-10'), parseDate('2026-12-09'));
    expect(r.corrected).toBe(true);
    expect(formatDate(r.start)).toBe('2026-12-10');
    expect(formatDate(r.end)).toBe('2026-12-10');
    // 名札・保存する値・画面の表示が一致する
    expect(rangeLabel(r.start, r.end)).toBe('12/10〜12/10（1日間）');
  });

  it('日数の差は暦で数える', () => {
    expect(diffDays(parseDate('2026-11-01'), parseDate('2026-12-01'))).toBe(30);
    expect(diffDays(parseDate('2026-03-28'), parseDate('2026-03-29'))).toBe(1);
  });
});

describe('キーボード編集の1回分（設計 7.8.5）', () => {
  const r = { start: parseDate('2026-12-03'), end: parseDate('2026-12-08') }; // 12/03〜12/07

  it('← → は全体を1日ずつ動かし、期間の長さを保つ', () => {
    const { range, corrected } = stepRange(r, 1, 'move');
    expect(formatDate(range.start)).toBe('2026-12-04');
    expect(formatDate(range.end)).toBe('2026-12-09');
    expect(corrected).toBe(false);
  });

  it('Shift は終了日だけ、Ctrl は開始日だけ動かす', () => {
    expect(formatDate(stepRange(r, 1, 'end').range.end)).toBe('2026-12-09');
    expect(formatDate(stepRange(r, 1, 'end').range.start)).toBe('2026-12-03');
    expect(formatDate(stepRange(r, 1, 'start').range.start)).toBe('2026-12-04');
    expect(formatDate(stepRange(r, 1, 'start').range.end)).toBe('2026-12-08');
  });

  it('開始を終了より後へ動かすと、終了を開始の翌日の始まりに補正する（元に戻さない）', () => {
    let cur = r;
    let corrected = false;
    for (let i = 0; i < 6; i++) ({ range: cur, corrected } = stepRange(cur, 1, 'start'));
    expect(corrected).toBe(true);
    expect(formatDate(cur.start)).toBe('2026-12-09');
    expect(formatDate(addDays(cur.end, -1))).toBe('2026-12-09');
  });

  it('終了を開始より前へ動かしても、1日間に補正する', () => {
    let cur = r;
    for (let i = 0; i < 10; i++) cur = stepRange(cur, -1, 'end').range;
    expect(formatDate(cur.start)).toBe('2026-12-03');
    expect(formatDate(cur.end)).toBe('2026-12-04');
  });
});

describe('棒の名札（読み上げ。設計 7.8.3）', () => {
  const m = toGanttTasks(
    [
      item({
        id: 'a',
        name: '設計レビュー',
        progress: 60,
        plannedStartDate: '2026-11-05',
        plannedEndDate: '2026-11-10',
      }),
      item({ id: 'b', plannedStartDate: null, plannedEndDate: '2026-12-05', name: '開始未定' }),
    ],
    PROCS,
    OPTS,
  );
  it('名前・状態・期間・進捗率、期限切れはその旨を含む', () => {
    const t = m.tasks.find((x) => x.id === 'a');
    expect(t && barLabel(t)).toBe('設計レビュー。対応中。11/05〜11/10（6日間）。進捗60%、期限切れ');
  });
  it('開始日未設定は「予定開始日が未設定、予定終了日」', () => {
    const t = m.tasks.find((x) => x.id === 'b');
    expect(t && barLabel(t)).toBe('開始未定。対応中。予定開始日が未設定、予定終了日 12/05');
  });
});

describe('RV4-014〜016 ほか：表記・並び・アーカイブ・畳んだ状態', () => {
  it('日付は設計の例のとおり2桁（12/03）', () => {
    expect(rangeLabel(parseDate('2026-12-03'), parseDate('2026-12-07'))).toBe(
      '12/03〜12/07（5日間）',
    );
  });

  it('工程の中の並び：開始日未設定のタスクは末尾（設計 7.8.2。RV4-015）', () => {
    const m = toGanttTasks(
      [
        item({ id: 'su', plannedStartDate: null, plannedEndDate: '2026-11-01' }),
        item({ id: 'b', plannedStartDate: '2026-12-01', plannedEndDate: '2026-12-02' }),
        item({ id: 'a', plannedStartDate: '2026-11-20', plannedEndDate: '2026-11-21' }),
      ],
      PROCS,
      OPTS,
    );
    expect(m.tasks.filter((t) => t.parent === 'r:r1').map((t) => t.id)).toEqual(['a', 'b', 'su']);
  });

  it('アーカイブ中（isArchived、または #42 の projectIsArchived）の棒に archived を付ける（RV4-007）', () => {
    const m = toGanttTasks(
      [
        item({ id: 'a' }),
        item({
          id: 'b',
          projectId: 'p2',
          projectName: 'P2',
          processId: 'r3',
          projectIsArchived: true,
        }),
        item({ id: 'c', projectId: 'p3', projectName: 'P3', processId: null }),
      ],
      PROCS,
      { ...OPTS, isArchived: (id) => id === 'p3' },
    );
    const flag = (id: string): unknown => m.tasks.find((t) => t.id === id)?.['archived'];
    expect(flag('a')).toBe(false);
    expect(flag('b')).toBe(true);
    expect(flag('c')).toBe(true);
  });

  it('畳んだ見出し行は、データを作り直しても閉じたまま（RV4-016）', () => {
    const m = toGanttTasks([item({ id: 'a' })], PROCS, {
      ...OPTS,
      isCollapsed: (id) => id === 'r:r1',
    });
    expect(m.tasks.find((t) => t.id === 'r:r1')?.open).toBe(false);
  });

  it('「日付未設定」欄の並び：プロジェクト → 工程（設定順・工程なしは末尾）→ 登録順（order。同じ値なら受け取った順。RV4-005・SEC-095）', () => {
    const none = { plannedStartDate: null, plannedEndDate: null };
    const sorted = sortUndated(
      [
        item({ id: 'none-late', processId: null, ...none }),
        item({ id: 'r2-order2', processId: 'r2', order: 2, ...none }),
        item({ id: 'r2-order1', processId: 'r2', order: 1, ...none }),
        item({ id: 'r1', processId: 'r1', ...none }),
        item({ id: 'p2', projectId: 'p2', processId: 'r3', ...none }),
      ],
      [{ id: 'p1' }, { id: 'p2' }],
      PROCS,
    );
    expect(sorted.map((t) => t.id)).toEqual(['r1', 'r2-order1', 'r2-order2', 'none-late', 'p2']);
  });
});
