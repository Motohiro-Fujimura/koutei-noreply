import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Gantt, Tooltip, Willow, type IApi, type ITask } from '@svar-ui/react-gantt';
import '@svar-ui/react-gantt/style.css';
import './gantt-skin.css';
import { addDays, STATUS_LABEL, TODAY, type Dataset, type Status } from './data';
import { TodayLine } from './TodayLine';
import { installBarA11y } from './a11y';
import { TASK_TYPES, START_UNSET_SPAN, toGanttTasks } from './mapping';

export type Scale = 'day' | 'week' | 'month';

const WD = ['日', '月', '火', '水', '木', '金', '土'];
const fmtMD = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;

// 設計 7.8.4：日 32px／週 1週112px／月 1か月96px（スマホは 24／84／72）
// 日付は常に1日単位で扱う（lengthUnit=day）ため、cellWidth は「1日あたり」で与える
function scaleConfig(scale: Scale, phone: boolean) {
  const monthTop = {
    unit: 'month' as const,
    step: 1,
    format: (d: Date) => `${d.getFullYear()}年${d.getMonth() + 1}月`,
  };
  if (scale === 'day')
    return {
      cellWidth: phone ? 24 : 32,
      scales: [
        monthTop,
        { unit: 'day' as const, step: 1, format: (d: Date) => `${d.getDate()}` },
        { unit: 'day' as const, step: 1, format: (d: Date) => WD[d.getDay()]! },
      ],
    };
  if (scale === 'week')
    return {
      cellWidth: phone ? 84 : 112,
      scales: [monthTop, { unit: 'week' as const, step: 1, format: (d: Date) => `${d.getDate()}` }],
    };
  return {
    cellWidth: phone ? 72 : 96,
    scales: [
      { unit: 'year' as const, step: 1, format: (d: Date) => `${d.getFullYear()}年` },
      { unit: 'month' as const, step: 1, format: (d: Date) => `${d.getMonth() + 1}月` },
    ],
  };
}

export interface SaveResult {
  ok: boolean;
  conflict?: boolean;
}
export interface GanttViewProps {
  data: Dataset;
  scale: Scale;
  readonly: boolean;
  phone: boolean;
  hideDone: boolean;
  /** 保存の疑似 API。conflict で 409 を再現する */
  save?: (id: number, start: Date | null, end: Date) => Promise<SaveResult>;
  onApi?: (api: IApi) => void;
  onPick?: (id: number) => void;
  onNotice?: (msg: string) => void;
}

function StatusCell({ row }: { row: ITask }) {
  const s = row['status'] as Status | undefined;
  if (!s) return null;
  return <span className={`badge badge-${s}`}>■{STATUS_LABEL[s]}</span>;
}

function Bar({ data, withName }: { data: ITask; withName?: boolean }) {
  if (data.type === 'summary') return null;
  const overdue = String(data.type).endsWith('overdue');
  const soon = String(data.type).endsWith('soon');
  return (
    <span className="bar-inner">
      {overdue && <b aria-hidden="true">! </b>}
      {soon && <span aria-hidden="true">⏱ </span>}
      {data.type === 'done' && <span aria-hidden="true">✓ </span>}
      {withName ? `${data.text} ` : ''}
      {data['startUnset'] ? '' : `${data.progress ?? 0}%`}
      {data['startUnset'] && <span className="su-label">開始日未設定</span>}
    </span>
  );
}

function TipContent({ data }: { data: object }) {
  const t = (data as { task?: ITask }).task;
  if (!t || t.type === 'summary') return null;
  const st = STATUS_LABEL[(t['status'] as Status) ?? 'todo'];
  const end = addDays(t.end!, -1);
  const su = Boolean(t['startUnset']);
  const over = String(t.type).endsWith('overdue') ? '、期限切れ' : '';
  return (
    <div className="tip">
      {su
        ? `${t.text}、${st}、予定開始日が未設定、予定終了日 ${fmtMD(end)}${over}`
        : `${t.text}、${st}、${fmtMD(t.start!)}〜${fmtMD(end)}、進捗${t.progress ?? 0}%${over}`}
    </div>
  );
}

export function GanttView({
  data,
  scale,
  readonly,
  phone,
  hideDone,
  save,
  onApi,
  onPick,
  onNotice,
}: GanttViewProps) {
  const mapped = useMemo(() => toGanttTasks(data, { hideDone }), [data, hideDone]);
  const sc = useMemo(() => scaleConfig(scale, phone), [scale, phone]);
  const committed = useRef(new Map<number, { start: Date | null; end: Date }>());
  const reverting = useRef(false);
  const [api, setApi] = useState<IApi | null>(null);

  useEffect(() => {
    const host = document.getElementById('gantt-host');
    if (!api || !host) return;
    return installBarA11y(api, host, (m) => onNotice?.(m), readonly);
  }, [api, readonly, onNotice]);

  const BarT = useMemo(
    () => (p: { data: ITask }) => <Bar data={p.data} withName={phone} />,
    [phone],
  );

  const columns = useMemo(
    () =>
      phone
        ? [{ id: 'text', header: 'タスク名', flexgrow: 1 }]
        : [
            { id: 'text', header: 'タスク名', width: 170 },
            { id: 'assignee', header: '担当者', width: 90 },
            { id: 'status', header: '状態', width: 90, cell: StatusCell },
          ],
    [phone],
  );

  const init = useCallback(
    (api: IApi) => {
      onApi?.(api);
      setApi(api);
      for (const t of mapped.tasks) {
        if (t.type !== 'summary')
          committed.current.set(t.id as number, {
            start: t['startUnset'] ? null : t.start!,
            end: addDays(t.end!, -1),
          });
      }
      api.on('select-task', (ev: { id: number | string }) => onPick?.(Number(ev.id)));
      api.on('update-task', (ev) => {
        if (ev.inProgress || reverting.current || !save) return;
        const evId = Number(ev.id);
        const old = committed.current.get(evId);
        if (!old) return;
        const cur = api.getTask(ev.id) as ITask;
        const startUnset = old.start === null;
        const nextStart = startUnset ? null : cur.start!;
        const nextEnd = addDays(cur.end!, -1);
        const revert = (msg: string) => {
          reverting.current = true;
          const sv = old.start ?? addDays(old.end, -START_UNSET_SPAN);
          api.exec('update-task', { id: ev.id, task: { start: sv, end: addDays(old.end, 1) } });
          reverting.current = false;
          onNotice?.(msg);
        };
        if (nextStart && nextStart > nextEnd)
          return revert('予定開始日は予定終了日以前にしてください。');
        save(evId, nextStart, nextEnd).then(
          (r) => {
            if (r.ok) committed.current.set(evId, { start: nextStart, end: nextEnd });
            else
              revert(
                r.conflict ? '競合（409）：棒を元の日付に戻しました。' : '保存に失敗しました。',
              );
          },
          () => revert('保存に失敗しました。'),
        );
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mapped, save],
  );

  return (
    <Willow fonts={false}>
      <Tooltip content={TipContent}>
        <Gantt
          key={`${mapped.tasks.length}-${hideDone}-${phone}`}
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
          start={addDays(TODAY, -14)}
          end={addDays(TODAY, 10 * 7)}
        />
      </Tooltip>
      <TodayLine api={api} scaleKey={`${scale}-${hideDone}`} />
    </Willow>
  );
}
