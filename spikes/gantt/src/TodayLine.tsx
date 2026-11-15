import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IApi } from '@svar-ui/react-gantt';
import { TODAY } from './data';

const DAY = 86_400_000;

/**
 * 無償（MIT）版では markers（縦の線）が無効化されているため、当日の線は自前で描く。
 * 日程の領域（.wx-area）へポータルで差し込み、_start と1日の幅から位置を求める。
 */
export function TodayLine({ api, scaleKey }: { api: IApi | null; scaleKey: string }) {
  const [state, setState] = useState<{ left: number; el: Element } | null>(null);
  useEffect(() => {
    if (!api) return;
    let alive = true;
    const calc = () => {
      if (!alive) return;
      const s = api.getState() as unknown as {
        _start?: Date;
        _scales?: { lengthUnitWidth: number };
      };
      const el = document.querySelector('#gantt-host .wx-area');
      if (!s._start || !s._scales || !el) return;
      const left = Math.round(
        ((TODAY.getTime() - s._start.getTime()) / DAY) * s._scales.lengthUnitWidth,
      );
      setState((p) => (p && p.left === left && p.el === el ? p : { left, el }));
    };
    calc();
    const t = setInterval(calc, 300);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [api, scaleKey]);
  if (!state) return null;
  return createPortal(
    <div className="today-line" style={{ left: state.left }} data-testid="today-line">
      <span className="today-flag">
        今日 {TODAY.getMonth() + 1}/{TODAY.getDate()}
      </span>
    </div>,
    state.el,
  );
}
