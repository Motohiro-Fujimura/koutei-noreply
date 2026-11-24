import type { IApi, ITask } from '@svar-ui/react-gantt';
import { messages } from '../../messages';
import { addDays, fmtMD, isSummaryId, rangeLabel } from './mapping';

const m = messages.gantt;

/** 棒の名札・読み上げの文（設計 7.8.3：「設計レビュー、対応中、12/01〜12/05、進捗60%」） */
export function barLabel(t: ITask): string {
  const kind = String(t.type);
  const extra = kind.endsWith('overdue')
    ? `、${m.bar.overdue}`
    : kind.endsWith('soon')
      ? `、${m.bar.soon}`
      : '';
  if (t.type === 'summary' || isSummaryId(t.id ?? '')) {
    return m.bar.labelSummary(
      t.text ?? '',
      rangeLabel(t.start as Date, addDays(t.end as Date, -1)),
    );
  }
  const status = String(t['statusName'] ?? '');
  const end = addDays(t.end as Date, -1);
  if (t['startUnset']) return m.bar.labelStartUnset(t.text ?? '', status, fmtMD(end), extra);
  return m.bar.label(
    t.text ?? '',
    status,
    rangeLabel(t.start as Date, end),
    t.progress ?? 0,
    extra,
  );
}

/**
 * 棒の要素の `data-id` から、タスクの ID を取り出す。部品は文字列の ID の先頭に「:」を付けて数値の ID と区別する
 * （例：`:task-257`）。
 */
export function barIdOf(el: Element): string {
  const a = el.getAttribute('data-id') ?? '';
  return a.startsWith(':') ? a.slice(1) : a;
}

export interface BarRange {
  /** 部品の開始・終了（終了は翌日の始まり） */
  start: Date;
  end: Date;
}

export type EditKey = 'move' | 'end' | 'start';

/**
 * キーボード編集の1回分（設計 7.8.5）。← → で全体、Shift で終了日、Ctrl で開始日を、1日ずつ動かす。
 * 開始が終了以後になったら、終了を開始の翌日の始まり（＝予定終了日は開始日と同じ日）へ補正する（部品の自動補正と同じ）。
 */
export function stepRange(
  r: BarRange,
  dir: -1 | 1,
  mode: EditKey,
): { range: BarRange; corrected: boolean } {
  let start = r.start;
  let end = r.end;
  if (mode === 'move') {
    start = addDays(start, dir);
    end = addDays(end, dir);
  } else if (mode === 'end') {
    end = addDays(end, dir);
  } else {
    start = addDays(start, dir);
  }
  if (start >= end) return { range: { start, end: addDays(start, 1) }, corrected: true };
  return { range: { start, end }, corrected: false };
}

export interface BarA11yOptions {
  /** 閲覧のみか（Space で編集に入る時点の値を読む） */
  readonly: () => boolean;
  announce: (message: string) => void;
  /** 編集の開始・終了（保留の判定に使う） */
  onEditing?: (editing: boolean) => void;
  /** 強調する ID（他の利用者の変更。約2秒） */
  highlighted?: () => ReadonlySet<string>;
  /** 棒の Enter で詳細を開く */
  onOpen: (id: string) => void;
}

/**
 * 後始末の関数。`refresh` は名札・色・強調・読み取り専用だけを付け直す（編集の状態は保つ）。
 * `cancelEdit` は編集中なら Esc と同じく元の日付へ戻して通知する（編集していなければ何もしない。RVT-003）。
 */
export type BarA11yHandle = (() => void) & {
  refresh: () => void;
  cancelEdit: (message: string) => void;
};

/**
 * SVAR の棒は tabindex=-1・役割なし・名前なしのため、設計 9章・DES-111 を満たすようアプリ側で補う（試作と同じ）。
 *  1) 棒に tabindex=0・role=button・aria-label を付ける。仮想化で棒が出入りするので MutationObserver で付け直す。
 *     あわせて、状態の色（`--bar-tag`）・強調（`data-changed`）・読み取り専用（`data-readonly`。アーカイブ中）を付ける。
 *  2) キーボード編集：Space で編集に入る →（←→ 全体、Shift+←→ 終了日、Ctrl+←→ 開始日）→ Enter 確定／Esc 取消。
 *     編集中に焦点が棒の外へ出たら取り消す（RV4-008）。アーカイブ中の棒は編集に入らない（RV4-007）。
 *     開始日未設定の棒は開始を動かせない（RV4-009）。
 *
 * 戻り値は後始末の関数。編集の状態はこの中に持つため、データが変わるたびに付け直してはいけない（BUG-001）。
 * データの変更で名札などを付け直すときは `refresh` を呼ぶ（編集の状態は保つ）。
 */
export function installBarA11y(api: IApi, host: HTMLElement, opts: BarA11yOptions): BarA11yHandle {
  const patch = () => {
    const changed = opts.highlighted?.();
    host.querySelectorAll<HTMLElement>('.wx-bar[data-id]').forEach((el) => {
      const id = barIdOf(el);
      const t = api.getTask(id) as ITask | undefined;
      if (!t) return;
      const text = barLabel(t);
      if (el.getAttribute('aria-label') !== text) el.setAttribute('aria-label', text);
      if (el.getAttribute('role') !== 'button') el.setAttribute('role', 'button');
      if (el.getAttribute('tabindex') !== '0') el.setAttribute('tabindex', '0');
      const tag: unknown = t['tag'];
      if (typeof tag === 'string' && el.style.getPropertyValue('--bar-tag') !== tag) {
        el.style.setProperty('--bar-tag', tag);
      }
      const on = changed?.has(id) ? 'true' : null;
      if (el.getAttribute('data-changed') !== on) {
        if (on) el.setAttribute('data-changed', on);
        else el.removeAttribute('data-changed');
      }
      const ro = t['archived'] === true ? 'true' : null;
      if (el.getAttribute('data-readonly') !== ro) {
        if (ro) el.setAttribute('data-readonly', ro);
        else el.removeAttribute('data-readonly');
      }
    });
  };
  const mo = new MutationObserver(patch);
  // 棒の出入り（仮想化）と、棒の移動・伸縮（位置と幅の style の変更）のあとで付け直す。patch は同じ値を書かないので止まる
  mo.observe(host, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style'],
  });
  patch();

  let edit: { id: string; range: BarRange; orig: BarRange; startUnset: boolean } | null = null;
  const apply = (progress: boolean) => {
    if (!edit) return;
    void api.exec('update-task', {
      id: edit.id,
      task: { start: edit.range.start, end: edit.range.end },
      inProgress: progress,
    });
  };
  const finish = () => {
    edit = null;
    opts.onEditing?.(false);
  };
  /**
   * 編集を取り消して元の日付へ戻す。部品への通知（inProgress）が非同期に出ても、保留の解除が先にならないよう、
   * 戻しの要求が終わってから解除する（RV4-008 ②）。
   */
  const cancel = (message: string) => {
    const e = edit;
    if (!e) return;
    edit = null;
    opts.announce(message);
    const done = () => {
      window.setTimeout(() => opts.onEditing?.(false), 0);
    };
    // 部品が作り直される途中などで exec が例外・拒否になっても、保留の解除は必ず行う
    try {
      void Promise.resolve(
        api.exec('update-task', {
          id: e.id,
          task: { start: e.orig.start, end: e.orig.end },
          inProgress: true,
        }),
      ).then(done, done);
    } catch {
      done();
    }
  };
  const onKey = (ev: KeyboardEvent) => {
    const bar = (ev.target as HTMLElement).closest<HTMLElement>('.wx-bar[data-id]');
    if (!bar) return;
    const id = barIdOf(bar);
    const t = api.getTask(id) as ITask | undefined;
    if (!t) return;
    const summary = t.type === 'summary' || isSummaryId(id);
    if (!edit) {
      if (summary) return;
      if (ev.key === ' ') {
        ev.preventDefault();
        if (opts.readonly()) return;
        if (t['archived'] === true) {
          opts.announce(m.save.archived);
          return;
        }
        const start = t.start as Date;
        const end = t.end as Date;
        edit = {
          id,
          range: { start, end },
          orig: { start, end },
          startUnset: t['startUnset'] === true,
        };
        opts.onEditing?.(true);
        opts.announce(
          edit.startUnset
            ? m.edit.startUnsetStart(t.text ?? '', fmtMD(addDays(end, -1)))
            : m.edit.start(t.text ?? '', rangeLabel(start, addDays(end, -1))),
        );
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        opts.onOpen(id);
      }
      return;
    }
    // 編集中は、編集している棒のキーだけを受ける
    if (id !== edit.id) return;
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      ev.preventDefault();
      const dir = ev.key === 'ArrowRight' ? 1 : -1;
      const mode: EditKey = ev.shiftKey ? 'end' : ev.ctrlKey ? 'start' : 'move';
      if (mode === 'start' && edit.startUnset) {
        opts.announce(m.edit.startFixed);
        return;
      }
      const { range, corrected } = stepRange(edit.range, dir, mode);
      edit.range = range;
      apply(true);
      const label = rangeLabel(range.start, addDays(range.end, -1));
      opts.announce(
        corrected
          ? `${m.edit.corrected(fmtMD(addDays(range.end, -1)))}${label}`
          : m.edit.moved(label),
      );
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      // 通知は1つにまとめる（RVT-007）。日付を変えたときは保存の結果（GanttView の保存の処理）だけを出す
      const same =
        edit.range.start.getTime() === edit.orig.start.getTime() &&
        edit.range.end.getTime() === edit.orig.end.getTime();
      if (same) opts.announce(m.edit.unchanged);
      else apply(false);
      finish();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      cancel(m.edit.cancelled);
    }
  };
  // 編集中に焦点が棒の外へ出たら取り消す（別の棒で矢印を押すと最初の棒が動く、保留が続く、を防ぐ）
  const onFocusOut = (ev: FocusEvent) => {
    if (!edit) return;
    const to = ev.relatedTarget as Element | null;
    const keep = to?.closest?.('.wx-bar[data-id]');
    if (keep && barIdOf(keep) === edit.id) return;
    cancel(m.edit.cancelled);
  };
  host.addEventListener('keydown', onKey, true);
  host.addEventListener('focusout', onFocusOut, true);
  const dispose = () => {
    mo.disconnect();
    host.removeEventListener('keydown', onKey, true);
    host.removeEventListener('focusout', onFocusOut, true);
    if (edit) finish();
  };
  return Object.assign(dispose, { refresh: patch, cancelEdit: cancel });
}
