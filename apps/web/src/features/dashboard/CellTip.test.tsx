import { MantineProvider } from '@mantine/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModal } from '../../components/AppModal';
import { CellTip, type CellTipHandle } from './CellTip';

// 名札の部品の単体（RVF-119〜121・124）。本物の AppModal・dialogStack と組み合わせる
const HEADER = 37;
const SHORT = '短い';
const LONG = '長い名札の文字がここに入る';
const tip = () => screen.queryByTestId('dash-cell-tip');
const rect = (o: Partial<DOMRect>) =>
  ({ top: 0, bottom: 0, left: 0, right: 0, height: 0, ...o }) as DOMRect;

// 画面の外から状態を動かすための持ち物（描画の中では書き換えず、effect で入れる）
const ctl = {
  setOpen: (_v: boolean) => undefined as void,
  setRows: (_v: string[]) => undefined as void,
};
const onClose = vi.fn();

function Harness() {
  const frame = useRef<HTMLDivElement>(null);
  const ref = useRef<CellTipHandle>(null);
  const [open, o] = useState(false);
  const [rows, r] = useState(['a', 'b']);
  useEffect(() => {
    ctl.setOpen = o;
    ctl.setRows = r;
  }, [o, r]);
  return (
    <MantineProvider>
      <div
        ref={frame}
        data-testid="frame"
        onFocus={() => ref.current?.refresh()}
        onMouseOver={(e) => ref.current?.hover(e.target)}
      >
        <table>
          <tbody>
            {rows.map((id) => (
              <tr key={id}>
                <td data-tip={id === 'a' ? SHORT : LONG} data-testid={`cell-${id}`}>
                  <a href="#x">{id}</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <CellTip ref={ref} frame={frame} headerHeight={HEADER} rows={rows} />
      <AppModal
        opened={open}
        onClose={() => {
          onClose();
          o(false);
        }}
        title="予告"
      >
        中身
      </AppModal>
    </MantineProvider>
  );
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
  onClose.mockClear();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document.documentElement, 'clientWidth');
  vi.restoreAllMocks();
});

const frameEl = () => screen.getByTestId('frame');
const mockFrame = () =>
  vi
    .spyOn(frameEl(), 'getBoundingClientRect')
    .mockReturnValue(rect({ top: 0, bottom: 400, left: 0, right: 600, height: 400 }));

describe('CellTip', () => {
  it('前の名札が右の端にあっても、替えた名札は原点で実寸を測って寄せる（RVF-119）', () => {
    render(<Harness />);
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      value: 500,
    });
    // 幅は、left が 0 のときだけ実寸（300）。前の位置のままなら細く（20）測られる
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains('dash-cell-tip') && this.style.left !== '0px' ? 20 : 300;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
    const a = screen.getByTestId('cell-a');
    const b = screen.getByTestId('cell-b');
    vi.spyOn(a, 'getBoundingClientRect').mockReturnValue(
      rect({ top: 100, bottom: 120, left: 450, right: 480 }),
    );
    vi.spyOn(b, 'getBoundingClientRect').mockReturnValue(
      rect({ top: 100, bottom: 120, left: 450, right: 480 }),
    );
    fireEvent.mouseOver(a);
    expect(tip()?.style.left).toBe('196px');
    fireEvent.mouseOver(b);
    expect(tip()).toHaveTextContent(LONG);
    expect(tip()?.style.left).toBe('196px');
  });

  it('名札が出た後にダイアログが開くと消える。Esc 1 回で閉じるのはダイアログだけ（RVF-120）', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    fireEvent.mouseOver(screen.getByTestId('cell-a'));
    expect(tip()).not.toBeNull();
    act(() => ctl.setOpen(true));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(tip()).toBeNull();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(tip()).toBeNull();
  });

  it('再取得で基準の行が消えたら名札も消える（RVF-121）', () => {
    render(<Harness />);
    fireEvent.mouseOver(screen.getByTestId('cell-b'));
    expect(tip()).toHaveTextContent(LONG);
    act(() => ctl.setRows(['a']));
    expect(tip()).toBeNull();
  });

  it('固定の見出しの下に隠れたセルの名札は消える（RVF-121）', () => {
    render(<Harness />);
    mockFrame();
    const a = screen.getByTestId('cell-a');
    const spy = vi
      .spyOn(a, 'getBoundingClientRect')
      .mockReturnValue(rect({ top: 100, bottom: 120, left: 0, right: 50 }));
    fireEvent.mouseOver(a);
    expect(tip()).not.toBeNull();
    spy.mockReturnValue(rect({ top: 10, bottom: 30, left: 0, right: 50 })); // 見出し（0〜37）の下
    fireEvent.scroll(frameEl());
    expect(tip()).toBeNull();
  });

  it('枠の要素の scroll では名札が残る（RVF-105・124）', () => {
    render(<Harness />);
    mockFrame();
    const a = screen.getByTestId('cell-a');
    vi.spyOn(a, 'getBoundingClientRect').mockReturnValue(
      rect({ top: 100, bottom: 120, left: 0, right: 50 }),
    );
    fireEvent.mouseOver(a);
    fireEvent.scroll(frameEl());
    expect(tip()).not.toBeNull();
  });

  it('基準のセルが DOM から外れると、scroll で消える（isConnected。RVF-124）', () => {
    render(<Harness />);
    const a = screen.getByTestId('cell-a');
    fireEvent.mouseOver(a);
    expect(tip()).not.toBeNull();
    a.remove();
    fireEvent.scroll(window);
    expect(tip()).toBeNull();
  });
});
