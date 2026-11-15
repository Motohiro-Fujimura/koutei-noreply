import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { generate, kindOf, STATUS_LABEL, type Dataset } from './data';
import { GanttView, type SaveResult, type Scale } from './GanttView';
import { toGanttTasks } from './mapping';

// ?n=300 件数 / scale=day|week|month / ro=1 閲覧のみ / phone=1 / conflict=1 保存を409にする / xss=1 危険な名前を混ぜる
const q = new URLSearchParams(location.search);
const N = Number(q.get('n') ?? 300);
const PHONE = q.get('phone') === '1';

function makeData(): Dataset {
  const ds = generate(N);
  if (q.get('xss') === '1') {
    ds.tasks[0]!.name = '<img src=x onerror="window.__xss=1">タスク<script>window.__xss=2</script>';
    ds.tasks[1]!.name = '"><svg onload="window.__xss=3">';
  }
  return ds;
}

declare global {
  interface Window {
    __t0: number;
    __ready?: number;
    __xss?: number;
    __api?: unknown;
  }
}

function App() {
  const data = useMemo(makeData, []);
  const [scale, setScale] = useState<Scale>((q.get('scale') as Scale) ?? 'day');
  const [hideDone, setHideDone] = useState(false);
  const [notice, setNotice] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const readonly = q.get('ro') === '1' || PHONE;
  const undated = useMemo(() => toGanttTasks(data, { hideDone }).undated, [data, hideDone]);
  const save = useMemo(
    () =>
      (_id: number, _s: Date | null, _e: Date): Promise<SaveResult> =>
        new Promise((r) =>
          setTimeout(
            () => r(q.get('conflict') === '1' ? { ok: false, conflict: true } : { ok: true }),
            50,
          ),
        ),
    [],
  );
  const pickedTask = picked ? data.tasks.find((t) => t.id === picked) : undefined;

  return (
    <div style={{ width: PHONE ? 375 : 1280, margin: '0 auto', fontFamily: 'sans-serif' }}>
      <h1 style={{ fontSize: 18 }}>ガントチャート</h1>
      <fieldset style={{ border: 0, padding: 0 }}>
        <legend>表示単位</legend>
        {(['day', 'week', 'month'] as const).map((s) => (
          <label key={s} style={{ marginRight: 8 }}>
            <input type="radio" name="scale" checked={scale === s} onChange={() => setScale(s)} />
            {s === 'day' ? '日' : s === 'week' ? '週' : '月'}
          </label>
        ))}
        <label>
          <input
            type="checkbox"
            checked={hideDone}
            onChange={(e) => setHideDone(e.target.checked)}
          />
          完了を隠す
        </label>
      </fieldset>
      <div role="status" aria-live="polite" id="notice">
        {notice}
      </div>
      <div id="gantt-host" style={{ height: 560, border: '1px solid #ccc' }}>
        <GanttView
          data={data}
          scale={scale}
          readonly={readonly}
          phone={PHONE}
          hideDone={hideDone}
          save={save}
          onApi={(a) => (window.__api = a)}
          onPick={setPicked}
          onNotice={setNotice}
        />
      </div>
      <details open style={{ maxHeight: 240, overflow: 'auto' }}>
        <summary>日付未設定（{undated.length}件）</summary>
        <table>
          <tbody>
            {undated.map((t) => (
              <tr key={t.id}>
                <td>{t.name}</td>
                <td>{t.assignee}</td>
                <td>{STATUS_LABEL[t.status]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      {PHONE && pickedTask && (
        <div
          role="dialog"
          aria-label="タスクの要約"
          id="sheet"
          style={{
            position: 'fixed',
            bottom: 0,
            left: 0,
            right: 0,
            background: '#fff',
            borderTop: '1px solid #888',
            padding: 12,
          }}
        >
          <div>{pickedTask.name}</div>
          <div>
            {STATUS_LABEL[pickedTask.status]} / {kindOf(pickedTask)}
          </div>
          <button onClick={() => setPicked(null)}>閉じる</button>
        </div>
      )}
    </div>
  );
}

window.__t0 = performance.now();
createRoot(document.getElementById('root')!).render(
  q.get('strict') === '1' ? (
    <StrictMode>
      <App />
    </StrictMode>
  ) : (
    <App />
  ),
);
// 最初の棒が出て、さらに2フレーム後（描画反映の目安）
const iv = setInterval(() => {
  if (document.querySelector('.wx-bar')) {
    clearInterval(iv);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => (window.__ready = performance.now() - window.__t0)),
    );
  }
}, 5);
