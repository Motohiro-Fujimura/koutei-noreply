import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { Z_FLOATING } from '../../lib/layers';
import { topmostDialogId, useTopmostDialogId } from '../../lib/dialogStack';

/** 端の余白（px）の既定。値の本体は CSS の `--tip-edge`（styles.css の :root）で、ここは読めないときの予備 */
const EDGE_FALLBACK = 4;
const edgeOf = (el: HTMLElement): number => {
  const v = parseFloat(getComputedStyle(el).getPropertyValue('--tip-edge'));
  return Number.isFinite(v) ? v : EDGE_FALLBACK;
};

export interface CellTipHandle {
  /** マウスが枠の中の要素に乗った（名札の対象のセルを覚える） */
  hover: (target: EventTarget) => void;
  /** マウスが枠を出た。行き先が名札なら消さない */
  leave: (to: EventTarget | null) => void;
  /** 焦点・マウスの状態から、出す名札を決め直す */
  refresh: () => void;
  /** 閉じる（リンクを押したとき。次に別のセルへ移るまで出さない） */
  dismiss: () => void;
}

/** 省略されている（文字が枠からあふれている）か。セルとその中の要素のどれかが当てはまれば省略 */
function isTruncated(cell: HTMLElement): boolean {
  if (cell.scrollWidth > cell.clientWidth) return true;
  return Array.from(cell.querySelectorAll<HTMLElement>('*')).some(
    (el) => el.scrollWidth > el.clientWidth,
  );
}

const cellOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>('td[data-tip]') : null;

/**
 * 期限一覧の名札（設計 7.5「仮想化した表の省略の補い」②。5.10 の例外。UI-004）。
 * 枠に 1 つだけ。セルの `data-tip`（全文）を、省略されているときだけ、焦点・マウスで出す。
 * 親（DueTable）を描き直さないよう、出し入れはこの部品の中の状態で行う。
 * 全文は DOM にあり読み上げに出るので `aria-hidden`（二重に読ませない）。ダイアログの Esc の仕組み
 * （dialogStack）の外にあり、ダイアログが開いている間は出さない。WCAG 1.4.13：Esc で閉じる・名札の上へ
 * マウスを移せる（セルと隙間なし）・消すまで出ている。
 */
export const CellTip = forwardRef<
  CellTipHandle,
  {
    frame: RefObject<HTMLElement | null>;
    /** 枠の上端に固定した見出しの高さ（px）。この下に隠れたセルの名札は出さない */
    headerHeight: number;
    /** 行の配列。替わったら（再取得で行が消えたとき）出す名札を決め直す */
    rows: unknown;
  }
>(function CellTip({ frame, headerHeight, rows }, ref) {
  const [view, setView] = useState<{ text: string; anchor: HTMLElement } | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const hovered = useRef<HTMLElement | null>(null);
  const dismissed = useRef<HTMLElement | null>(null);

  const place = useCallback(() => {
    const tip = tipRef.current;
    if (!tip || !view) return;
    const { anchor } = view;
    const f = frame.current;
    const r = anchor.getBoundingClientRect();
    const fr = f?.getBoundingClientRect();
    // 見える範囲：上は固定の見出しの下から、下・右は横・縦のスクロールバーの手前まで（測れない枠では判定しない）
    const measured = !!f && !!fr && fr.height > 0;
    const visTop = measured ? fr.top + headerHeight : 0;
    const visBottom = measured ? fr.bottom - (f.offsetHeight - f.clientHeight) : 0;
    const visRight = measured ? fr.right - (f.offsetWidth - f.clientWidth) : 0;
    // 基準のセルが DOM から外れた・見える範囲から外れたら消す（Tab での枠のスクロールでは消えない）
    if (
      !anchor.isConnected ||
      (measured &&
        fr &&
        (r.bottom < visTop || r.top > visBottom || r.right < fr.left || r.left > visRight))
    ) {
      setView(null);
      return;
    }
    // 前の位置のまま測ると、右の端では細く測られる。いったん原点に戻して実寸を測る（RVF-119）
    tip.style.left = '0px';
    tip.style.top = '0px';
    const edge = edgeOf(tip);
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const below = r.bottom + h + edge <= window.innerHeight;
    const maxLeft = document.documentElement.clientWidth - w - edge;
    tip.style.top = `${below ? r.bottom : Math.max(edge, r.top - h)}px`; // セルとの隙間なし（hoverable）
    tip.style.left = `${Math.max(edge, Math.min(r.left, maxLeft))}px`;
  }, [view, frame, headerHeight]);

  useLayoutEffect(place, [place]);

  const refresh = useCallback(() => {
    const f = frame.current;
    // 焦点のセルを優先し、なければマウスの下のセル
    const focusCell = f?.contains(document.activeElement) ? cellOf(document.activeElement) : null;
    if (hovered.current && !hovered.current.isConnected) hovered.current = null;
    const cell = focusCell ?? hovered.current;
    if (cell !== dismissed.current) dismissed.current = null;
    const text = cell?.dataset.tip;
    if (
      !cell ||
      !text ||
      cell === dismissed.current ||
      topmostDialogId() !== null ||
      !isTruncated(cell)
    ) {
      setView(null);
      return;
    }
    setView((prev) =>
      prev && prev.anchor === cell && prev.text === text ? prev : { text, anchor: cell },
    );
  }, [frame]);

  // 再取得で行が替わったら、出す名札を決め直す（消えた行の名札を残さない。RVF-121）
  useEffect(() => {
    refresh();
  }, [rows, refresh]);

  // 名札が出た後にダイアログが開いたら消す（同時に出さない。Esc は dialogStack の仕組みに任せる。RVF-120）
  const dialogId = useTopmostDialogId();
  useEffect(() => {
    if (dialogId !== null) setView(null);
  }, [dialogId]);

  useImperativeHandle(
    ref,
    () => ({
      hover: (target) => {
        const cell = cellOf(target);
        if (cell === hovered.current) return;
        hovered.current = cell;
        refresh();
      },
      leave: (to) => {
        if (to instanceof Node && tipRef.current?.contains(to)) return;
        hovered.current = null;
        refresh();
      },
      refresh,
      dismiss: () => {
        dismissed.current = view?.anchor ?? null;
        setView(null);
      },
    }),
    [refresh, view],
  );

  const open = view !== null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      dismissed.current = view?.anchor ?? null;
      setView(null);
    };
    document.addEventListener('keydown', onKey);
    // 枠・ページのスクロールと画面幅の変化：消さずに測り直す（見える範囲から外れたときだけ place が消す）
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, place, view]);

  if (!view) return null;
  return (
    <div
      ref={tipRef}
      aria-hidden="true"
      className="dash-cell-tip"
      data-testid="dash-cell-tip"
      style={{ position: 'fixed', zIndex: Z_FLOATING }}
      onMouseLeave={(e) => {
        // 枠へ戻るなら残す。それ以外へ出たら、マウスの状態を捨てて決め直す
        const to = e.relatedTarget;
        if (to instanceof Node && frame.current?.contains(to)) return;
        hovered.current = null;
        refresh();
      }}
    >
      {view.text}
    </div>
  );
});
