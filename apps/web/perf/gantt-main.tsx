import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GanttView, type SaveResult, type Scale } from '../src/features/gantt/GanttView';
import type { GanttItem } from '../src/features/gantt/types';
import { stateColor } from '../src/lib/stateColor';
import '../src/styles.css';
import { generate, PERF_DUE_SOON_DAYS, PERF_TODAY } from './gantt-data';

/**
 * SCR-08 のガント部品（GanttView）を、300件で単独に描く計測用の入口（本番ビルド・実ブラウザ）。
 * ?n=件数 &scale=day|week|month &ro=1（閲覧のみ） &phone=1 &conflict=1（保存を失敗にする） &xss=1 &strict=1
 * window に、描画の完了の目安（`__ready`）・部品の API（`__api`）・データの差し替え（`__setItems`）・
 * 保存・通知・保留の記録（`__saves`・`__notices`・`__dragging`）を出す。
 */
const q = new URLSearchParams(location.search);
const N = Number(q.get('n') ?? 300);
const PHONE = q.get('phone') === '1';

declare global {
  interface Window {
    __t0: number;
    __ready?: number;
    __api?: unknown;
    __xss?: number;
    __setItems?: (f: (prev: GanttItem[]) => GanttItem[]) => void;
    __saves: { id: string; start: string | null; end: string }[];
    __notices: string[];
    __dragging: boolean[];
  }
}
window.__saves = [];
window.__notices = [];
window.__dragging = [];

const SEED = generate(N);
if (q.get('xss') === '1') {
  const a = SEED.items[0];
  const b = SEED.items[1];
  if (a) a.name = '<img src=x onerror="window.__xss=1">タスク<script>window.__xss=2</script>';
  if (b) b.name = '"><svg onload="window.__xss=3">';
}

// ?arch=1：proj-1 をアーカイブ中として扱う（棒を操作できないことの確認）
const isArchived = (id: string) => q.get('arch') === '1' && id === 'proj-1';
const tag = (id: string) => stateColor(id === 's-done' ? 3 : id === 's-doing' ? 2 : 1, 3).tag;
const fmt = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function Perf() {
  const [items, setItems] = useState(SEED.items);
  useEffect(() => {
    window.__setItems = setItems;
  }, []);
  const [scale, setScale] = useState<Scale>((q.get('scale') as Scale | null) ?? 'day');
  const save = useMemo(
    () =>
      (id: string, start: Date | null, end: Date): Promise<SaveResult> => {
        window.__saves.push({ id, start: start ? fmt(start) : null, end: fmt(end) });
        return new Promise((r) =>
          setTimeout(
            () => r(q.get('conflict') === '1' ? { ok: false, message: '' } : { ok: true }),
            30,
          ),
        );
      },
    [],
  );
  const onNotice = useCallback((m: string) => window.__notices.push(m), []);
  const onDragging = useCallback((d: boolean) => window.__dragging.push(d), []);
  return (
    <div style={{ width: PHONE ? 375 : 1280, margin: '0 auto' }}>
      <fieldset>
        <legend>表示単位</legend>
        {(['day', 'week', 'month'] as const).map((s) => (
          <label key={s}>
            <input type="radio" name="scale" checked={scale === s} onChange={() => setScale(s)} />
            {s}
          </label>
        ))}
      </fieldset>
      <div id="gantt-host" className="gantt-host">
        <GanttView
          items={items}
          processes={SEED.processes}
          today={PERF_TODAY}
          dueSoonDays={PERF_DUE_SOON_DAYS}
          scale={scale}
          readonly={q.get('ro') === '1' || PHONE}
          phone={PHONE}
          hideDone={false}
          tagOf={tag}
          save={save}
          isArchived={isArchived}
          onApi={(a) => (window.__api = a)}
          onNotice={onNotice}
          onDragging={onDragging}
          onPick={(id) => window.__notices.push(`pick:${id}`)}
          onOpen={(id) => window.__notices.push(`open:${id}`)}
        />
      </div>
    </div>
  );
}

window.__t0 = performance.now();
const root = createRoot(document.getElementById('root') as HTMLElement);
root.render(
  q.get('strict') === '1' ? (
    <StrictMode>
      <Perf />
    </StrictMode>
  ) : (
    <Perf />
  ),
);
// 最初の棒が出て、さらに2フレーム後（描画反映の目安）
const iv = setInterval(() => {
  if (document.querySelector('.wx-bar')) {
    clearInterval(iv);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        window.__ready = performance.now() - window.__t0;
      }),
    );
  }
}, 5);
