import { Locale } from '@svar-ui/react-core';
import { Gantt, Tooltip, Willow, type IApi, type ITask } from '@svar-ui/react-gantt';
import '@svar-ui/react-gantt/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { messages } from '../../messages';
import { barIdOf, barLabel, installBarA11y, type BarA11yHandle } from './a11y';
import {
  addDays,
  diffDays,
  fmtMD,
  fromBarRange,
  parseDate,
  rangeLabel,
  START_UNSET_SPAN,
  TASK_TYPES,
  toGanttTasks,
  type GanttMapped,
} from './mapping';
import { TodayLine } from './TodayLine';
import type { GanttItem, GanttProcess } from './types';
import './gantt-skin.css';

const m = messages.gantt;

export type Scale = 'day' | 'week' | 'month';

/** 週の始まりは月曜（設計 7.8.4。部品の既定は日曜。RV4-006）。ほかの語は部品の既定のまま */
const WEEK_STARTS_MONDAY = { calendar: { weekStart: 1 } };

const WD = ['日', '月', '火', '水', '木', '金', '土'];

/**
 * 設計 7.8.4：日 32px（スマートフォン 24px）／週 112px（84px）／月 102px（スマートフォンも 102px。部品の最小幅。ADR-008）。
 * 上段は日・週が「2026年11月」、月が年。下段は日と曜日／週の開始日／月。
 */
export function scaleConfig(scale: Scale, phone: boolean) {
  const monthTop = {
    unit: 'month' as const,
    step: 1,
    format: (d: Date) => `${d.getFullYear()}年${d.getMonth() + 1}月`,
  };
  if (scale === 'day') {
    return {
      cellWidth: phone ? 24 : 32,
      scales: [
        monthTop,
        { unit: 'day' as const, step: 1, format: (d: Date) => `${d.getDate()}` },
        { unit: 'day' as const, step: 1, format: (d: Date) => WD[d.getDay()] ?? '' },
      ],
    };
  }
  if (scale === 'week') {
    return {
      cellWidth: phone ? 84 : 112,
      scales: [monthTop, { unit: 'week' as const, step: 1, format: (d: Date) => `${d.getDate()}` }],
    };
  }
  return {
    cellWidth: 102,
    scales: [
      { unit: 'year' as const, step: 1, format: (d: Date) => `${d.getFullYear()}年` },
      { unit: 'month' as const, step: 1, format: (d: Date) => `${d.getMonth() + 1}月` },
    ],
  };
}

const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, d.getDate());

/** 初期の表示範囲（設計 7.8.4）。タスクの期間が外にあれば広げる（上限は全タスクの前後2年） */
export function initialRange(
  scale: Scale,
  today: Date,
  tasks: readonly ITask[],
): { start: Date; end: Date } {
  let start: Date;
  let end: Date;
  if (scale === 'day') {
    start = addDays(today, -14);
    end = addDays(today, 70);
  } else if (scale === 'week') {
    start = addMonths(today, -1);
    end = addMonths(today, 6);
  } else {
    start = addMonths(today, -3);
    end = addMonths(today, 18);
  }
  let min: Date | null = null;
  let max: Date | null = null;
  for (const t of tasks) {
    if (t.type === 'summary') continue;
    if (t.start && (!min || t.start < min)) min = t.start;
    if (t.end && (!max || t.end > max)) max = t.end;
  }
  if (min && min < start) start = addDays(min, -7);
  if (max && max > end) end = addDays(max, 7);
  if (min && max) {
    // 全タスクの前後2年を超えて広げない
    const lo = addMonths(min, -24);
    const hi = addMonths(max, 24);
    if (start < lo) start = lo;
    if (end > hi) end = hi;
  }
  return { start, end };
}

export interface SaveResult {
  ok: boolean;
  /** 失敗のとき、棒を戻したあとに知らせる文 */
  message?: string;
}

export interface GanttViewProps {
  /** 画面内で一意の ID（部品の外枠。当日の線・棒の補完が使う） */
  hostId?: string;
  items: readonly GanttItem[];
  processes: readonly GanttProcess[];
  /** サーバーが決めた日本時間の当日・期限間近日数 */
  today: string;
  dueSoonDays: number;
  scale: Scale;
  /** 閲覧のみ（閲覧者・スマートフォン・アーカイブ中） */
  readonly: boolean;
  phone: boolean;
  hideDone: boolean;
  /** 状態の色（棒の色） */
  tagOf: (statusId: string) => string;
  /** 日程の保存。成功しなければ棒を元の日付へ戻す（409・失敗） */
  save?: (id: string, start: Date | null, end: Date) => Promise<SaveResult>;
  /** そのプロジェクトがアーカイブ中か（棒の操作を戻す） */
  isArchived?: (projectId: string) => boolean;
  /** 棒・行を押したとき（PC は詳細を開く。スマートフォンは要約のシート） */
  onPick?: (id: string) => void;
  /** キーボードの Enter（詳細を開く） */
  onOpen?: (id: string) => void;
  onApi?: (api: IApi) => void;
  /** 読み上げ・表示用の通知 */
  onNotice?: (message: string) => void;
  /** 棒の操作中（ドラッグ・キーボード編集）。他の人の変更の反映を保留する */
  onDragging?: (dragging: boolean) => void;
  /** 強調する ID（他の利用者の変更） */
  highlighted?: ReadonlySet<string>;
  /** 描画の完了を測るための合図（性能の計測用） */
  onMapped?: (mapped: GanttMapped) => void;
}

function StatusCell({ row }: { row: ITask }) {
  const name: unknown = row['statusName'];
  if (typeof name !== 'string') return null;
  return (
    <span className="status-badge">
      {row['isDone'] ? <span aria-hidden="true">✓</span> : null}
      <span
        className="color-swatch"
        style={{ background: String(row['tag'] ?? '') }}
        aria-hidden="true"
      />
      <bdi>{name}</bdi>
    </span>
  );
}

function Bar({ data, withName }: { data: ITask; withName?: boolean }) {
  if (data.type === 'summary') return null;
  const kind = String(data.type);
  const overdue = kind.endsWith('overdue');
  const soon = kind.endsWith('soon');
  return (
    <span className="bar-inner">
      {overdue ? (
        <b aria-hidden="true" className="bar-mark">
          !{' '}
        </b>
      ) : null}
      {soon ? (
        <span aria-hidden="true" className="bar-mark">
          ⏱{' '}
        </span>
      ) : null}
      {data.type === 'done' ? (
        <span aria-hidden="true" className="bar-mark">
          ✓{' '}
        </span>
      ) : null}
      {withName ? <bdi>{data.text} </bdi> : null}
      {data['startUnset'] ? null : <span className="bar-pct-in">{`${data.progress ?? 0}%`}</span>}
      {/* 棒が短くて中に入らないときは、棒の右に出す（設計 7.8.3。切り替えは gantt-skin.css の幅の判定）。読み上げは棒の名札にある */}
      {data['startUnset'] ? null : (
        <span className="bar-pct-out" aria-hidden="true">
          {`${data.progress ?? 0}%`}
        </span>
      )}
      {data['startUnset'] ? <span className="su-label">{m.bar.startUnset}</span> : null}
    </span>
  );
}

function TipContent({ data }: { data: object }) {
  const t = (data as { task?: ITask }).task;
  if (!t || t.type === 'summary') return null;
  // タスク名などは文字として出す（SEC-018：生の HTML を差し込まない）
  return <div className="tip">{barLabel(t)}</div>;
}

interface ChartState {
  _start?: Date;
  _scales?: { lengthUnitWidth: number };
}

/** 指定した日が日程の中央に来る位置へ移動する。部品の準備ができるまで（最大2秒）待つ */
export function scrollToDate(api: IApi, date: Date, hostId = 'gantt-host'): void {
  let tries = 0;
  const run = () => {
    const s = api.getState() as unknown as ChartState;
    const chart = document.querySelector(`#${hostId} .wx-chart`);
    if (!s._start || !s._scales || !chart) {
      if (tries++ < 40) window.setTimeout(run, 50);
      return;
    }
    const x = diffDays(s._start, date) * s._scales.lengthUnitWidth;
    void api.exec('scroll-chart', { left: Math.max(0, Math.round(x - chart.clientWidth / 2)) });
  };
  run();
}

/** [今日へ]：当日の線が見える位置へ移動する（設計 7.8.4） */
export function scrollToToday(api: IApi, today: string, hostId = 'gantt-host'): void {
  scrollToDate(api, parseDate(today), hostId);
}

/**
 * SCR-08 のガント部品（SVAR React Gantt 2.8.2。ADR-008）。試作（spikes/gantt）の確定事項を製品にしたもの。
 * 外枠は `fonts={false}`（外部 CDN から字体を読まない。設計 16章-7）。当日の線・開始日未設定の菱形・棒の名前・
 * キーボード編集は部品の外で補う。SVAR は jsdom で描画できないため、この部品の描画は実ブラウザで確かめる
 * （Vitest ではデータ変換と部品に渡す値まで）。
 */
export function GanttView({
  hostId = 'gantt-host',
  items,
  processes,
  today,
  dueSoonDays,
  scale,
  readonly,
  phone,
  hideDone,
  tagOf,
  save,
  isArchived,
  onPick,
  onOpen,
  onApi,
  onNotice,
  onDragging,
  highlighted,
  onMapped,
}: GanttViewProps) {
  // 利用者が畳んだ見出し行。データの差し替え（他の人の追加・削除）で開き直さないよう覚えておく（RV4-016）
  const [collapsedRows] = useState(() => new Set<string>());
  const mapped = useMemo(
    () =>
      toGanttTasks(items, processes, {
        today,
        dueSoonDays,
        hideDone,
        tagOf,
        noProcessLabel: m.noProcess,
        ...(isArchived ? { isArchived } : {}),
        isCollapsed: (rowId) => collapsedRows.has(rowId),
      }),
    [items, processes, today, dueSoonDays, hideDone, tagOf, isArchived, collapsedRows],
  );
  useEffect(() => {
    onMapped?.(mapped);
  }, [mapped, onMapped]);

  const sc = useMemo(() => scaleConfig(scale, phone), [scale, phone]);
  const range = useMemo(
    () => initialRange(scale, parseDate(today), mapped.tasks),
    [scale, today, mapped.tasks],
  );
  const [api, setApi] = useState<IApi | null>(null);

  // 最新の値を、部品の中の処理から読む（部品は初期化の関数を1回しか呼ばないため）
  const latest = useRef({
    readonly,
    mapped,
    save,
    isArchived,
    onPick,
    onOpen,
    onNotice,
    onDragging,
    highlighted,
    onApi,
  });
  useEffect(() => {
    latest.current = {
      readonly,
      mapped,
      save,
      isArchived,
      onPick,
      onOpen,
      onNotice,
      onDragging,
      highlighted,
      onApi,
    };
  });
  const reverting = useRef(false);
  const sawInvalid = useRef(false);
  const committed = useRef(mapped.committed);
  useEffect(() => {
    committed.current = mapped.committed;
  }, [mapped]);

  // キーボード編集の状態は installBarA11y の中にあるので、データ（mapped）が変わっても、親の再描画で mapped が作り直されても付け直さない（BUG-001）。
  // readonly も依存に入れない（latest.current から読む）。閲覧のみへの切り替えは、下の cancelEdit の効果で編集を取り消して扱う（RVT-003）
  const a11y = useRef<BarA11yHandle | null>(null);
  useEffect(() => {
    const host = document.getElementById(hostId);
    if (!api || !host) return undefined;
    const handle = installBarA11y(api, host, {
      readonly: () => latest.current.readonly,
      announce: (msg) => latest.current.onNotice?.(msg),
      onEditing: (e) => latest.current.onDragging?.(e),
      highlighted: () => latest.current.highlighted ?? new Set<string>(),
      onOpen: (id) => latest.current.onOpen?.(id),
    });
    a11y.current = handle;
    return () => {
      a11y.current = null;
      handle();
    };
  }, [api, hostId]);
  // 編集中に閲覧のみへ変わったら、Esc と同じく元の日付へ戻して通知する（RVT-003）
  useEffect(() => {
    if (readonly) a11y.current?.cancelEdit(m.edit.cancelledReadonly);
  }, [readonly]);
  // データが変わったら、名札・色・読み取り専用だけを付け直す（編集の状態は保つ）
  useEffect(() => {
    a11y.current?.refresh();
  }, [mapped]);

  // 初めて開いたときは当日へ。表示単位を切り替えたときは、画面中央の日付を保つ（設計 7.8.4）
  const centerRef = useRef<Date | null>(null);
  const frozen = useRef(false);
  const lastScale = useRef<Scale | null>(null);
  useEffect(() => {
    const chart = document.querySelector(`#${hostId} .wx-chart`);
    if (!api || !chart) return undefined;
    const onScroll = () => {
      if (frozen.current) return;
      const s = api.getState() as unknown as ChartState;
      if (!s._start || !s._scales) return;
      const days = (chart.scrollLeft + chart.clientWidth / 2) / s._scales.lengthUnitWidth;
      centerRef.current = addDays(s._start, Math.round(days));
    };
    chart.addEventListener('scroll', onScroll, { passive: true });
    return () => chart.removeEventListener('scroll', onScroll);
  }, [api, hostId, phone, hideDone, mapped.tasks.length]);
  useEffect(() => {
    if (!api) return undefined;
    const target =
      lastScale.current === null ? parseDate(today) : (centerRef.current ?? parseDate(today));
    lastScale.current = scale;
    frozen.current = true;
    const t = window.setTimeout(() => {
      scrollToDate(api, target, hostId);
      window.setTimeout(() => (frozen.current = false), 300);
    }, 120);
    return () => window.clearTimeout(t);
    // 当日・データの更新では動かさない（読んでいる位置を保つ）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, scale, phone, hideDone]);

  // 強調の付け外し（約2秒）は、棒の付け直しを待たず、強調の集合が変わったときに行う
  useEffect(() => {
    const host = document.getElementById(hostId);
    if (!host) return;
    host.querySelectorAll<HTMLElement>('.wx-bar[data-id]').forEach((el) => {
      const id = barIdOf(el);
      if (highlighted?.has(id)) el.setAttribute('data-changed', 'true');
      else el.removeAttribute('data-changed');
    });
  }, [highlighted, hostId, mapped]);

  // ドラッグがどこで離されても保留を解く（変更が起きない操作では最後の更新が来ないため）
  useEffect(() => {
    const release = () => window.setTimeout(() => latest.current.onDragging?.(false), 0);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, []);

  const BarT = useMemo(() => {
    const Template = (p: { data: ITask }) => <Bar data={p.data} withName={phone} />;
    return Template;
  }, [phone]);

  const columns = useMemo(
    () =>
      phone
        ? [{ id: 'text', header: m.cols.name, flexgrow: 1 }]
        : [
            { id: 'text', header: m.cols.name, width: 140 },
            { id: 'assignee', header: m.cols.assignee, width: 70 },
            { id: 'statusName', header: m.cols.status, width: 98, cell: StatusCell },
          ],
    [phone],
  );

  const init = useCallback(
    (a: IApi) => {
      latest.current.onApi?.(a);
      setApi(a);
      a.on('select-task', (ev: { id: number | string }) => {
        const id = String(ev.id);
        if (/^[pr]:/.test(id)) return; // 見出し行は何も開かない
        latest.current.onPick?.(id);
      });
      // マウスのドラッグ中（部品は update-task ではなく drag-task を出す）。他の人の変更の反映を保留する
      a.on('drag-task', (ev: { inProgress?: boolean }) => {
        if (ev.inProgress) latest.current.onDragging?.(true);
      });
      // アーカイブ中のプロジェクトの棒は、つかめない（設計 7.8.5・RV4-007。部品が許す場合）
      a.intercept('drag-task', (ev: { id: string | number }) => {
        const t = a.getTask(ev.id) as ITask | undefined;
        return t?.['archived'] !== true;
      });
      a.on('open-task', (ev: { id: string | number; mode?: boolean }) => {
        const id = String(ev.id);
        if (ev.mode === false) collapsedRows.add(id);
        else collapsedRows.delete(id);
      });
      a.on('update-task', (ev) => {
        const id = String(ev.id);
        if (ev.inProgress) {
          const raw = (ev as { task?: { start?: unknown; end?: unknown } }).task;
          if (raw?.start instanceof Date && raw.end instanceof Date && raw.start >= raw.end) {
            sawInvalid.current = true;
          }
          latest.current.onDragging?.(true);
          return;
        }
        latest.current.onDragging?.(false);
        const corrected = sawInvalid.current;
        sawInvalid.current = false;
        const saveFn = latest.current.save;
        if (reverting.current || !saveFn) return;
        const old = committed.current.get(id);
        if (!old) return;
        const cur = a.getTask(id) as ITask | undefined;
        if (!cur?.start || !cur.end) return;
        const startUnset = old.start === null;
        const r = fromBarRange(cur.start, cur.end);
        const nextStart = startUnset ? null : r.start;
        const nextEnd = r.end;
        const shownStart = old.start ?? addDays(old.end, -START_UNSET_SPAN);
        const revert = (msg: string) => {
          reverting.current = true;
          void a.exec('update-task', { id, task: { start: shownStart, end: addDays(old.end, 1) } });
          reverting.current = false;
          if (msg) latest.current.onNotice?.(msg);
        };
        // 部品が見せている形が、保存済みの値と違うか（開始日未設定の棒の開始を動かしたときなど）
        const shownDiffers =
          cur.start.getTime() !== shownStart.getTime() ||
          cur.end.getTime() !== addDays(old.end, 1).getTime();
        if (
          nextEnd.getTime() === old.end.getTime() &&
          (nextStart?.getTime() ?? null) === (old.start?.getTime() ?? null)
        ) {
          // 保存する値は変わらない。棒の形だけ動いていたら、保存済みの値へ戻す（RV4-009）
          if (shownDiffers) revert(startUnset ? m.edit.startFixed : '');
          return;
        }
        const projectId = String(cur['projectId'] ?? '');
        if (cur['archived'] === true || latest.current.isArchived?.(projectId)) {
          return revert(m.save.archived);
        }
        // 部品が自動で補正した場合（開始が終了以後）は、補正後の期間が1日間になる。ドラッグの途中の値は取れないため、
        // 「元の期間が2日以上で、結果が1日間、新しい開始が元の終了以後」を補正とみなして知らせる（設計 7.8.5）
        const oldDays = old.start ? diffDays(old.start, old.end) + 1 : 1;
        const inferred =
          !startUnset &&
          oldDays > 1 &&
          nextEnd.getTime() === r.start.getTime() &&
          r.start >= old.end;
        if (corrected || r.corrected || inferred) {
          latest.current.onNotice?.(m.edit.corrected(fmtMD(nextEnd)));
        }
        void saveFn(id, nextStart, nextEnd).then(
          (res) => {
            if (res.ok) {
              committed.current.set(id, { start: nextStart, end: nextEnd });
              if (startUnset) {
                // 開始日未設定の棒は、終了日の約2日前を仮の開始にして見せる。右端を動かしたあとも形をそろえる
                reverting.current = true;
                void a.exec('update-task', {
                  id,
                  task: { start: addDays(nextEnd, -START_UNSET_SPAN), end: addDays(nextEnd, 1) },
                });
                reverting.current = false;
              }
              if (!corrected && !r.corrected && !inferred) {
                latest.current.onNotice?.(
                  `${m.save.saved}${nextStart ? rangeLabel(nextStart, nextEnd) : fmtMD(nextEnd)}`,
                );
              }
            } else revert(res.message ?? m.save.failed);
          },
          () => revert(m.save.failed),
        );
      });
    },
    [collapsedRows],
  );

  return (
    <Locale words={WEEK_STARTS_MONDAY}>
      <Willow fonts={false}>
        <Tooltip content={TipContent}>
          <Gantt
            // phone・readonly は key に入れない。SVAR は columns・gridWidth・displayMode・cellWidth・readonly の変化を受けて内部を初期化し直すので、
            // 部品を作り直さなくても切り替わる。作り直すと、編集中の閲覧のみへの切り替えで棒が取り除かれて焦点が body へ落ち、
            // 通知も「取り消しました。」になる（RVT-010・011。実ブラウザで確認）
            key={String(hideDone)}
            tasks={mapped.tasks}
            links={[]}
            taskTypes={TASK_TYPES}
            scales={sc.scales}
            cellWidth={sc.cellWidth}
            cellHeight={36}
            scaleHeight={28}
            lengthUnit="day"
            durationUnit="day"
            columns={columns}
            gridWidth={phone ? 120 : 360}
            displayMode={phone ? 'chart' : undefined}
            readonly={readonly}
            taskTemplate={BarT}
            highlightTime={(d: Date, unit: string) =>
              unit === 'day' && (d.getDay() === 0 || d.getDay() === 6) ? 'weekend' : ''
            }
            init={init}
            start={range.start}
            end={range.end}
          />
        </Tooltip>
        <TodayLine
          api={api}
          today={today}
          scaleKey={`${scale}-${hideDone}-${phone}`}
          rangeKey={`${range.start.getTime()}-${range.end.getTime()}`}
          hostId={hostId}
        />
      </Willow>
    </Locale>
  );
}
