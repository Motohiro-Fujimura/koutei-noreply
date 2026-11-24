import { cleanup, render, screen } from '@testing-library/react';
import type { IApi } from '@svar-ui/react-gantt';
import { afterEach, describe, expect, it } from 'vitest';
import { messages } from '../../messages';
import { TodayLine } from './TodayLine';

// [TC-C09] 当日の線（設計 7.8.3。TC-239 の画面部分の単体）：位置の計算・旗の文言・部品の状態が無いとき
const HOST = 'gantt-host-test';

function mountHost(): HTMLElement {
  const host = document.createElement('div');
  host.id = HOST;
  const area = document.createElement('div');
  area.className = 'wx-area';
  host.appendChild(area);
  document.body.appendChild(host);
  return area;
}
const apiOf = (state: unknown) => ({ getState: () => state }) as unknown as IApi;

describe('TodayLine', () => {
  afterEach(() => {
    cleanup();
    document.getElementById(HOST)?.remove();
  });

  it('[TC-C09a] 目盛りの左端から当日までの日数 × 1 日の幅の位置に、「今日 M/D」の旗つきで出す', () => {
    mountHost();
    render(
      <TodayLine
        api={apiOf({
          _start: new Date(2026, 10, 1),
          _scales: { lengthUnitWidth: 40, start: new Date(2026, 10, 9) },
        })}
        today="2026-11-14"
        scaleKey="week"
        rangeKey="r"
        hostId={HOST}
      />,
    );
    const line = screen.getByTestId('today-line');
    expect(line.style.left).toBe('200px'); // 11/9 から 5 日 × 40
    expect(line).toHaveTextContent(messages.gantt.todayFlag('11/14'));
    expect(document.querySelector(`#${HOST} .wx-area`)).toContainElement(line);
  });

  it('[TC-C09b] 目盛りの左端（_scales.start）が無ければ表示開始日（_start）を基準にする', () => {
    mountHost();
    render(
      <TodayLine
        api={apiOf({ _start: new Date(2026, 10, 12), _scales: { lengthUnitWidth: 10 } })}
        today="2026-11-14"
        scaleKey="day"
        rangeKey="r"
        hostId={HOST}
      />,
    );
    expect(screen.getByTestId('today-line').style.left).toBe('20px');
  });

  it('[TC-C09c] 部品がまだ無い・内部の値が無い・日程の領域が無いときは何も描かない', () => {
    mountHost();
    const { rerender } = render(
      <TodayLine api={null} today="2026-11-14" scaleKey="w" rangeKey="r" hostId={HOST} />,
    );
    expect(screen.queryByTestId('today-line')).not.toBeInTheDocument();
    rerender(
      <TodayLine api={apiOf({})} today="2026-11-14" scaleKey="w" rangeKey="r" hostId={HOST} />,
    );
    expect(screen.queryByTestId('today-line')).not.toBeInTheDocument();
    rerender(
      <TodayLine
        api={apiOf({ _start: new Date(2026, 10, 1), _scales: { lengthUnitWidth: 5 } })}
        today="2026-11-14"
        scaleKey="w"
        rangeKey="r"
        hostId="no-such-host"
      />,
    );
    expect(screen.queryByTestId('today-line')).not.toBeInTheDocument();
  });
});
