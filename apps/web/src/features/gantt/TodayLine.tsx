import type { IApi } from '@svar-ui/react-gantt';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { messages } from '../../messages';
import { diffDays, fmtMD, parseDate } from './mapping';

/**
 * 当日の線（設計 7.8.3：縦に2px、上端に「今日 11/14」の旗。週・月でも当日の位置に出す）。
 * 無償（MIT）版では部品の縦の線（markers）が無効化されているため、自前で描く。日程の領域（.wx-area）へポータルで
 * 差し込み、部品の内部の値（表示開始日 `_start`・1日の幅 `_scales.lengthUnitWidth`）から位置を求める。
 * 内部の値に頼るため、部品の版は固定し、版を上げるときは操作確認を必ず回す（設計 7.8.9）。
 */
export function TodayLine({
  api,
  today,
  scaleKey,
  rangeKey,
  hostId,
}: {
  api: IApi | null;
  /** サーバーが決めた日本時間の当日（`yyyy-mm-dd`）。端末の時計は使わない */
  today: string;
  scaleKey: string;
  /** 表示範囲が変わったら変える値（位置を計算し直す） */
  rangeKey: string;
  hostId: string;
}) {
  const [state, setState] = useState<{ left: number; el: Element } | null>(null);
  useEffect(() => {
    if (!api) return undefined;
    let alive = true;
    const day = parseDate(today);
    const calc = () => {
      if (!alive) return;
      const s = api.getState() as unknown as {
        _start?: Date;
        _scales?: { lengthUnitWidth: number; start?: Date };
      };
      const el = document.querySelector(`#${hostId} .wx-area`);
      if (!s._start || !s._scales || !el) return;
      // 目盛りの左端は、表示開始日を含む週・月の始まり（_scales.start）。週・月の単位でずれないようにそちらを基準にする（RV4-006）
      const base = s._scales.start instanceof Date ? s._scales.start : s._start;
      const left = Math.round(diffDays(base, day) * s._scales.lengthUnitWidth);
      setState((p) => (p && p.left === left && p.el === el ? p : { left, el }));
    };
    // 単位・範囲・当日が変わったときだけ計算する（常時の計時はしない。RV4-017）。部品の内部の更新が少し遅れるため、数回に分ける
    calc();
    const timers = [60, 250, 800, 2000].map((ms) => window.setTimeout(calc, ms));
    return () => {
      alive = false;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [api, scaleKey, rangeKey, today, hostId]);
  if (!state) return null;
  return createPortal(
    <div className="today-line" style={{ left: state.left }} data-testid="today-line">
      <span className="today-flag">{messages.gantt.todayFlag(fmtMD(parseDate(today)))}</span>
    </div>,
    state.el,
  );
}
