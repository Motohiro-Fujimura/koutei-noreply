import type { IApi, ITask } from '@svar-ui/react-gantt';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../../messages';
import { GanttView } from './GanttView';
import { fmtMD } from './mapping';
import type { GanttItem } from './types';

/**
 * BUG-001（TC-238・RV4-008）の回帰試験：キーボード編集の途中で親が再描画されても、編集が続くこと。
 * 画面（SCR-08）は、編集の開始（保留の合図）と通知のたびに状態を変えて再描画する。現在は colorOf の安定化で tagOf は作り直されないが、
 * この試験の親は items・tagOf の両方を毎回作り直し、mapped が描画ごとに変わる最も厳しい条件にしている。
 * SVAR は jsdom で描画できないため、部品を偽物に置き換え（tasks を棒として描き、init に偽の API を渡す）、
 * GanttView と a11y.ts の結び付き（効果の付け直し）を確かめる。
 */
const m = messages.gantt;
const TID = 'a1b2c3d4-0000-4000-8000-000000000001';
const PID = 'a1b2c3d4-0000-4000-8000-0000000000ff';

type Handler = (ev: Record<string, unknown>) => void;
/** 偽の部品が受けた update-task の要求（試験ごとに空にする） */
const execLog: Record<string, unknown>[] = [];

vi.mock('@svar-ui/react-core', () => ({
  Locale: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./TodayLine', () => ({ TodayLine: () => null }));
vi.mock('@svar-ui/react-gantt', async () => {
  const react = await import('react');
  /** 偽の部品：最初の描画で init を1回呼び、tasks を `.wx-bar` として描く（部品と同じく data-id は「:」付き） */
  function Gantt(p: { tasks: ITask[]; init: (api: IApi) => void }) {
    const store = react.useRef(new Map<string, ITask>());
    const handlers = react.useRef(new Map<string, Handler[]>());
    const [, force] = react.useState(0);
    const api = react.useMemo(
      () =>
        ({
          getTask: (id: string | number) => store.current.get(String(id)),
          getState: () => ({}),
          on: (name: string, fn: Handler) => {
            handlers.current.set(name, [...(handlers.current.get(name) ?? []), fn]);
          },
          intercept: () => undefined,
          exec: (name: string, ev: Record<string, unknown>) => {
            if (name === 'update-task') {
              execLog.push(ev);
              const id = String(ev['id']);
              const cur = store.current.get(id);
              if (cur) store.current.set(id, { ...cur, ...(ev['task'] as object) });
              force((n) => n + 1);
            }
            (handlers.current.get(name) ?? []).forEach((fn) => fn(ev));
            return Promise.resolve();
          },
        }) as unknown as IApi,
      [],
    );
    if (store.current.size === 0) p.tasks.forEach((t) => store.current.set(String(t.id), t));
    // 部品と同じく、tasks の中身が変わったら取り込み直す（参照が変わっただけでは取り込まない。編集中の位置を保つため）
    const key = JSON.stringify(p.tasks);
    const seenRef = react.useRef(key);
    react.useEffect(() => {
      if (seenRef.current === key) return;
      seenRef.current = key;
      p.tasks.forEach((t) => store.current.set(String(t.id), t));
      force((n) => n + 1);
    });
    const initedRef = react.useRef(false);
    react.useEffect(() => {
      if (initedRef.current) return;
      initedRef.current = true;
      p.init(api);
    });
    return (
      <div className="wx-chart">
        {[...store.current.values()].map((t) => (
          <div
            key={String(t.id)}
            className="wx-bar"
            data-id={`:${String(t.id)}`}
            tabIndex={-1}
            style={{ left: `${(t.start as Date).getTime() % 997}px` }}
          />
        ))}
      </div>
    );
  }
  return {
    Gantt,
    Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
    Willow: ({ children }: { children: ReactNode }) => <>{children}</>,
  };
});

const item: GanttItem = {
  id: TID,
  version: 5,
  projectId: PID,
  projectName: 'E2Eガント試験',
  processId: null,
  name: '設計レビュー',
  plannedStartDate: '2026-12-01',
  plannedEndDate: '2026-12-05',
  status: { id: 's2', name: '対応中', isDone: false },
  progress: 40,
  plannedAssignee: null,
  projectIsArchived: false,
  order: 0,
};

/** 画面（Scr08GanttPage）と同じく保留・通知を親の状態に持つ。items・tagOf は描画のたびに作り直す（最も厳しい条件） */
function Parent(p: {
  items?: GanttItem[];
  readonly?: boolean;
  save: (id: string, start: Date | null, end: Date) => Promise<{ ok: boolean }>;
  notices: string[];
}) {
  const [, setDragging] = useState(false);
  const [, setNotice] = useState('');
  return (
    <div id="gantt-host">
      <GanttView
        items={p.items ?? [item]}
        processes={[]}
        today="2026-11-24"
        dueSoonDays={3}
        scale="day"
        readonly={p.readonly ?? false}
        phone={false}
        hideDone={false}
        tagOf={() => '#123456'}
        save={p.save}
        onDragging={setDragging}
        onNotice={(msg) => {
          p.notices.push(msg);
          setNotice(msg);
        }}
      />
    </div>
  );
}

afterEach(() => {
  cleanup();
  execLog.length = 0;
});

async function mount() {
  const notices: string[] = [];
  const save = vi.fn((_id: string, _s: Date | null, _e: Date) => Promise.resolve({ ok: true }));
  const view = render(<Parent save={save} notices={notices} />);
  const rerenderWith = (items: GanttItem[], readonly = false) =>
    view.rerender(<Parent items={items} readonly={readonly} save={save} notices={notices} />);
  const bar = await waitFor(() => {
    const el = view.container.querySelector<HTMLElement>(`.wx-bar[data-id=":${TID}"]`);
    expect(el?.getAttribute('role')).toBe('button');
    return el as HTMLElement;
  });
  const press = (key: string) =>
    act(() => {
      bar.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  return { bar, press, save, notices, rerenderWith };
}

describe('[BUG-001] キーボード編集は親の再描画で途切れない（TC-238・RV4-008）', () => {
  it('Space → → を3回 → Enter で、3日動かした日程を保存し、各段階を通知する', async () => {
    const { press, save, notices } = await mount();
    press(' ');
    expect(notices.at(-1)).toContain('編集中');
    for (let i = 0; i < 3; i++) press('ArrowRight');
    // 12/01〜12/05 を3日動かすと 12/04〜12/08
    expect(notices.at(-1)).toContain(fmtMD(new Date(2026, 11, 4)));
    expect(notices.at(-1)).toContain(fmtMD(new Date(2026, 11, 8)));
    press('Enter');
    // Enter の時点では通知せず、保存の結果だけを出す（RVT-007）
    expect(notices.at(-1)).toContain(fmtMD(new Date(2026, 11, 8)));
    await waitFor(() => expect(notices.at(-1)).toContain(m.save.saved));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [id, start, end] = save.mock.calls[0] ?? [];
    expect(id).toBe(TID);
    expect(start?.getTime()).toBe(new Date(2026, 11, 4).getTime());
    expect(end?.getTime()).toBe(new Date(2026, 11, 8).getTime());
  });

  it('Space → ← を2回 → Esc で、取り消しを通知し、保存しない', async () => {
    const { press, save, notices } = await mount();
    press(' ');
    press('ArrowLeft');
    press('ArrowLeft');
    expect(notices.at(-1)).toContain(fmtMD(new Date(2026, 10, 29)));
    press('Escape');
    expect(notices.at(-1)).toBe(m.edit.cancelled);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(save).not.toHaveBeenCalled();
  });

  it('編集していないとき items の名前・状態が変わると、棒の名札が新しくなる', async () => {
    const { bar, rerenderWith } = await mount();
    expect(bar.getAttribute('aria-label')).toContain('設計レビュー');
    rerenderWith([
      { ...item, name: '詳細設計レビュー', status: { id: 's3', name: '完了待ち', isDone: false } },
    ]);
    await waitFor(() => {
      const label = bar.getAttribute('aria-label') ?? '';
      expect(label).toContain('詳細設計レビュー');
      expect(label).toContain('完了待ち');
    });
  });

  it('編集中に items が変わっても、← → ・Enter が効く', async () => {
    const { press, save, rerenderWith } = await mount();
    press(' ');
    press('ArrowRight');
    rerenderWith([{ ...item, name: '名前だけ変わった' }]);
    press('ArrowRight');
    press('Enter');
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [, start, end] = save.mock.calls[0] ?? [];
    expect(start?.getTime()).toBe(new Date(2026, 11, 3).getTime());
    expect(end?.getTime()).toBe(new Date(2026, 11, 7).getTime());
  });

  it('日付を変えずに Enter を押すと「日程は変わっていません。」を出し、保存しない（RVT-007）', async () => {
    const { press, save, notices } = await mount();
    press(' ');
    press('Enter');
    expect(notices.at(-1)).toBe(m.edit.unchanged);
    await act(() => new Promise((r) => setTimeout(r, 10)));
    expect(save).not.toHaveBeenCalled();
  });

  it('編集中に閲覧のみへ変わると、元の日付へ戻して通知し、保存しない。その後 Space でも編集に入らない（RVT-003）', async () => {
    const { bar, press, save, notices, rerenderWith } = await mount();
    bar.focus();
    press(' ');
    press('ArrowRight');
    execLog.length = 0;
    rerenderWith([item], true);
    await waitFor(() => expect(notices.at(-1)).toBe(m.edit.cancelledReadonly));
    const back = execLog.at(-1) as { task: { start: Date; end: Date } } | undefined;
    expect(back?.task.start.getTime()).toBe(new Date(2026, 11, 1).getTime());
    expect(back?.task.end.getTime()).toBe(new Date(2026, 11, 6).getTime());
    expect(save).not.toHaveBeenCalled();
    // 部品は作り直さない：同じ棒が残り、焦点も棒に残る。通知は「取り消しました。」ではなく閲覧のみの文（RVT-010・011）
    expect(bar.isConnected).toBe(true);
    expect(document.activeElement).toBe(bar);
    expect(notices).not.toContain(m.edit.cancelled);
    const count = notices.length;
    act(() => {
      bar.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
      );
    });
    expect(notices.length).toBe(count);
  });

  it('編集していないときに閲覧のみへ変わっても、通知しない（RVT-003）', async () => {
    const { notices, rerenderWith } = await mount();
    rerenderWith([item], true);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(notices).toHaveLength(0);
  });
});
