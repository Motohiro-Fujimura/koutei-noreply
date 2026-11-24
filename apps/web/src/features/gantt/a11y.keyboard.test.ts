import type { IApi, ITask } from '@svar-ui/react-gantt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../../messages';
import { installBarA11y } from './a11y';
import { parseDate } from './mapping';

/**
 * キーボード編集の流れ（設計 7.8.5・DES-111。RV4-007〜009）。部品（SVAR）は jsdom で描画できないため、
 * 偽の API（getTask・exec）と DOM の棒で、a11y.ts の状態の動きだけを確かめる。
 */
const m = messages.gantt;

function task(id: string, over: Record<string, unknown> = {}): ITask {
  return {
    id,
    text: `タスク${id}`,
    start: parseDate('2026-12-03'),
    end: parseDate('2026-12-08'), // 12/03〜12/07
    progress: 0,
    type: 'task',
    statusName: '対応中',
    ...over,
  };
}

function setup(tasks: ITask[], opts: { readonly?: boolean } = {}) {
  const host = document.createElement('div');
  tasks.forEach((t) => {
    const el = document.createElement('div');
    el.className = 'wx-bar';
    el.setAttribute('data-id', `:${String(t.id)}`);
    el.tabIndex = 0;
    host.appendChild(el);
  });
  document.body.appendChild(host);
  const exec = vi.fn((..._args: unknown[]) => Promise.resolve());
  const api = {
    getTask: (id: string) => tasks.find((t) => String(t.id) === id),
    exec,
  } as unknown as IApi;
  const announce = vi.fn();
  const onEditing = vi.fn();
  const onOpen = vi.fn();
  const dispose = installBarA11y(api, host, {
    readonly: () => opts.readonly ?? false,
    announce,
    onEditing,
    onOpen,
  });
  const bar = (id: string) => host.querySelector<HTMLElement>(`[data-id=":${id}"]`) as HTMLElement;
  const press = (id: string, key: string, init: KeyboardEventInit = {}) =>
    bar(id).dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  return { host, exec, announce, onEditing, onOpen, bar, press, dispose };
}

const updates = (exec: ReturnType<typeof vi.fn>) =>
  exec.mock.calls
    .filter((c) => c[0] === 'update-task')
    .map((c) => c[1] as { id: string; task: { start: Date; end: Date }; inProgress?: boolean });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('棒の付与（役割・名前・tabindex・読み取り専用）', () => {
  it('棒に role=button・aria-label・tabindex=0 を付け、アーカイブ中は data-readonly を付ける', () => {
    const { bar, dispose } = setup([task('a'), task('b', { archived: true })]);
    expect(bar('a').getAttribute('role')).toBe('button');
    expect(bar('a').getAttribute('aria-label')).toBe(
      'タスクa。対応中。12/03〜12/07（5日間）。進捗0%',
    );
    expect(bar('a').hasAttribute('data-readonly')).toBe(false);
    expect(bar('b').getAttribute('data-readonly')).toBe('true');
    dispose();
  });
});

describe('Space → 矢印 → Enter／Esc', () => {
  it('Space で編集に入り（保留を始める）、← → で全体を動かし、Enter で確定する', () => {
    const { press, exec, announce, onEditing } = setup([task('a')]);
    press('a', ' ');
    expect(onEditing).toHaveBeenLastCalledWith(true);
    expect(announce.mock.calls[0]?.[0]).toBe(
      'タスクa。12/03〜12/07（5日間）。編集中。矢印で日付を変えます。Enter で確定、Esc で取り消します。',
    );
    press('a', 'ArrowRight');
    const [first] = updates(exec);
    expect(first?.inProgress).toBe(true);
    expect(first?.task.start).toEqual(parseDate('2026-12-04'));
    expect(first?.task.end).toEqual(parseDate('2026-12-09'));
    const before = announce.mock.calls.length;
    press('a', 'Enter');
    const last = updates(exec).at(-1);
    expect(last?.inProgress).toBe(false);
    // 日付を変えたときは Enter では通知しない（保存の結果だけを出す。RVT-007）
    expect(announce.mock.calls.length).toBe(before);
    expect(onEditing).toHaveBeenLastCalledWith(false);
  });

  it('Shift は終了日だけ、Ctrl は開始日だけ。開始が終了以後になったら補正を読み上げる', () => {
    const { press, exec, announce } = setup([task('a')]);
    press('a', ' ');
    press('a', 'ArrowRight', { shiftKey: true });
    expect(updates(exec)[0]?.task.end).toEqual(parseDate('2026-12-09'));
    expect(updates(exec)[0]?.task.start).toEqual(parseDate('2026-12-03'));
    for (let i = 0; i < 6; i++) press('a', 'ArrowRight', { ctrlKey: true });
    expect(announce.mock.calls.at(-1)?.[0]).toContain(m.edit.corrected('12/09'));
  });

  it('Esc で元の日付へ戻し、戻しの要求が終わってから保留を解く（RV4-008 ②）', async () => {
    const { press, exec, announce, onEditing } = setup([task('a')]);
    press('a', ' ');
    press('a', 'ArrowRight');
    exec.mockClear();
    onEditing.mockClear();
    press('a', 'Escape');
    const [restore] = updates(exec);
    expect(restore?.task.start).toEqual(parseDate('2026-12-03'));
    expect(restore?.task.end).toEqual(parseDate('2026-12-08'));
    expect(restore?.inProgress).toBe(true); // 保存しない
    expect(announce).toHaveBeenLastCalledWith(m.edit.cancelled);
    expect(onEditing).not.toHaveBeenCalled(); // 戻しが終わる前には解かない
    await vi.advanceTimersByTimeAsync(10);
    expect(onEditing).toHaveBeenCalledTimes(1);
    expect(onEditing).toHaveBeenLastCalledWith(false);
    // 取り消した後の矢印は何もしない
    exec.mockClear();
    press('a', 'ArrowRight');
    expect(exec).not.toHaveBeenCalled();
  });

  it('編集中に焦点が棒の外へ出たら取り消す。別の棒の矢印は最初の棒を動かさない（RV4-008 ①）', async () => {
    const { press, exec, bar, announce, onEditing, host } = setup([task('a'), task('b')]);
    press('a', ' ');
    press('a', 'ArrowRight');
    exec.mockClear();
    // 別の棒のキーは、編集している棒に効かせない
    press('b', 'ArrowRight');
    expect(exec).not.toHaveBeenCalled();
    // 焦点が外へ出る
    bar('a').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: host }));
    expect(updates(exec)[0]?.task.start).toEqual(parseDate('2026-12-03'));
    expect(announce).toHaveBeenLastCalledWith(m.edit.cancelled);
    await vi.advanceTimersByTimeAsync(10);
    expect(onEditing).toHaveBeenLastCalledWith(false);
  });

  it('同じ棒の中で焦点が動いても（relatedTarget が同じ棒）取り消さない', () => {
    const { press, exec, bar } = setup([task('a')]);
    press('a', ' ');
    exec.mockClear();
    bar('a').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: bar('a') }));
    expect(exec).not.toHaveBeenCalled();
  });

  it('編集に入っていないときの Enter は詳細を開く。見出し行は何もしない', () => {
    const { press, onOpen, onEditing } = setup([task('a'), task('r:x', { type: 'summary' })]);
    press('a', 'Enter');
    expect(onOpen).toHaveBeenCalledWith('a');
    press('r:x', ' ');
    expect(onEditing).not.toHaveBeenCalled();
  });
});

describe('操作できない棒（RV4-007・009）', () => {
  it('閲覧のみ（readonly）では Space で編集に入らない', () => {
    const { press, onEditing } = setup([task('a')], { readonly: true });
    press('a', ' ');
    expect(onEditing).not.toHaveBeenCalled();
  });

  it('アーカイブ中の棒は編集に入らず、理由を読み上げる', () => {
    const { press, onEditing, announce } = setup([task('a', { archived: true })]);
    press('a', ' ');
    expect(onEditing).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith(m.save.archived);
  });

  it('開始日未設定の棒：Ctrl＋矢印（開始）は動かさず、理由を読み上げる。終了日は動かせる', () => {
    const { press, exec, announce } = setup([task('a', { startUnset: true, type: 'su' })]);
    press('a', ' ');
    expect(announce.mock.calls[0]?.[0]).toContain('予定開始日が未設定、予定終了日 12/07');
    press('a', 'ArrowRight', { ctrlKey: true });
    expect(exec).not.toHaveBeenCalled();
    expect(announce).toHaveBeenLastCalledWith(m.edit.startFixed);
    press('a', 'ArrowRight', { shiftKey: true });
    expect(updates(exec)).toHaveLength(1);
  });
});

describe('[BUG-001] refresh：データの変更で付け直しても編集は続く', () => {
  it('編集中に refresh しても ← → と Enter が効き、名札は新しい値になる', () => {
    const tasks = [task('a')];
    const { exec, announce, press, bar, dispose } = setup(tasks);
    press('a', ' ');
    tasks[0] = { ...tasks[0], text: '名前変更' };
    dispose.refresh();
    expect(bar('a').getAttribute('aria-label')).toMatch(/^名前変更。/);
    press('a', 'ArrowRight');
    expect(announce).toHaveBeenLastCalledWith('12/04〜12/08（5日間）');
    press('a', 'Enter');
    expect(announce).toHaveBeenLastCalledWith('12/04〜12/08（5日間）');
    expect(updates(exec).at(-1)).toMatchObject({ id: 'a', inProgress: false });
    dispose();
  });

  it('日付を変えずに Enter を押すと「日程は変わっていません。」を出し、部品へは何も送らない（RVT-007）', () => {
    const { press, exec, announce, onEditing } = setup([task('a')]);
    press('a', ' ');
    press('a', 'Enter');
    expect(announce).toHaveBeenLastCalledWith(m.edit.unchanged);
    expect(updates(exec)).toHaveLength(0);
    expect(onEditing).toHaveBeenLastCalledWith(false);
  });

  it('cancelEdit は編集中なら元の日付へ戻して通知し、例外でも保留を解く。編集していなければ何もしない（RVT-003）', async () => {
    const { press, exec, announce, onEditing, dispose } = setup([task('a')]);
    dispose.cancelEdit('x');
    expect(announce).not.toHaveBeenCalled();
    press('a', ' ');
    press('a', 'ArrowRight');
    exec.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    dispose.cancelEdit(m.edit.cancelledReadonly);
    expect(announce).toHaveBeenLastCalledWith(m.edit.cancelledReadonly);
    await vi.advanceTimersByTimeAsync(5);
    expect(onEditing).toHaveBeenLastCalledWith(false);
    dispose();
  });
});
