import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import {
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Range,
  type Virtualizer,
} from '@tanstack/react-virtual';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from 'react';
import type { KanbanCard } from './types';

/**
 * かんばんの列ごとの仮想化（BUG-008 K1。詳細設計 7.7.2「描画の省略」・7.7.5「列の仮想化との両立」・ADR-012）。
 * 列の縦スクロールの枠（div.kanban-scroll）＞ ul.kanban-cards（高さ＝合計）＞ カードの li（絶対配置）。
 */
export const CARD_ESTIMATE = 248;
export const CARD_GAP = 8;
export const COLUMN_PAD = 8;
/** 31 枚以上の列だけ、見える範囲と前後の余分だけを描く（30 枚以下は全部描く） */
export const KANBAN_RENDER_ALL_MAX = 30;
const OVERSCAN = 3;
/** 枠の高さが測れない環境（jsdom）で使う見込みの枠 */
const FALLBACK_RECT = { width: 1024, height: 800 };

/** 直前に置いた・取り消した・動かしたカード（必ず描く。focus なら置いた後に焦点を戻す） */
export interface RecentCard {
  id: string;
  focus: boolean;
  /** 列の中の移動（⋮ のメニュー）：動かしたカードが見える位置へ列をスクロールする（絶対配置ではブラウザが追従しない） */
  scroll?: boolean;
  seq: number;
}

/** カードの li へ渡す、仮想化の位置・測り方・メニューの開閉の通知 */
export interface CardSlot {
  top: number;
  index: number;
  setSize: number;
  measure: (el: HTMLElement | null) => void;
  onMenuOpenChange: (open: boolean) => void;
}

export function VirtualCards({
  cards,
  confirmedCount,
  dragging,
  activeId,
  followActive,
  recent,
  onFocusCard,
  renderCard,
}: {
  cards: readonly KanbanCard[];
  /** 確定した盤（取得済み）での枚数。描き方（全部／仮想）はこれで決める */
  confirmedCount: number;
  dragging: boolean;
  activeId: string | null;
  /** キーボードでつかんでいる間、つかんだカードが見える位置へ列をスクロールする */
  followActive: boolean;
  recent: RecentCard | null;
  /** 列の中のカードへ焦点が来たことを知らせる（null は、列の中のカード以外の要素へ焦点が来たとき。列の外へ出たときは呼ばない） */
  onFocusCard: (id: string | null) => void;
  renderCard: (card: KanbanCard, index: number, slot: CardSlot) => ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // 描き方の切り替えは確定した盤の枚数で決め、ドラッグの間は切り替えない
  const wantBig = confirmedCount > KANBAN_RENDER_ALL_MAX;
  const [big, setBig] = useState(wantBig);
  if (!dragging && big !== wantBig) setBig(wantBig);

  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);

  // 必ず描くカード：つかんでいる・焦点がある・⋮ のメニューが開いている・直前に動かした
  const pinnedKey = useMemo(() => {
    const idx = [activeId, focusedId, menuId, recent?.id]
      .map((id) => (id ? cards.findIndex((c) => c.id === id) : -1))
      .filter((i) => i >= 0);
    return [...new Set(idx)].sort((a, b) => a - b).join(',');
  }, [cards, activeId, focusedId, menuId, recent?.id]);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const base = defaultRangeExtractor(range);
      if (!pinnedKey) return base;
      const extra = pinnedKey.split(',').map(Number);
      return [...new Set([...base, ...extra])].sort((a, b) => a - b);
    },
    [pinnedKey],
  );
  const getItemKey = useCallback((i: number) => cards[i]?.id ?? i, [cards]);

  // つかんでいるカードの高さは測り直さない（測り直しと配置の呼び合いを避ける）
  const heights = useRef(new Map<string, number>());
  const heldId = useRef<string | null>(null);
  // 列から消えたカード（削除・移動）の高さの記録を捨てる。ドラッグの間は捨てない
  // （つかんだカードを別の列の上へ運ぶと、元の列の途中の盤からは消える。元の列へ戻したときに測り直さないため。RVG-016）
  useEffect(() => {
    if (dragging) return;
    const ids = new Set(cards.map((c) => c.id));
    for (const id of heights.current.keys()) if (!ids.has(id)) heights.current.delete(id);
  }, [cards, dragging]);
  useEffect(() => {
    heldId.current = dragging ? activeId : null;
  }, [dragging, activeId]);
  const measureElement = useCallback((el: Element, entry: ResizeObserverEntry | undefined) => {
    const id = (el as HTMLElement).dataset.cardId;
    if (id && id === heldId.current && heights.current.has(id)) return heights.current.get(id) ?? 0;
    const h =
      Math.round(entry?.borderBoxSize[0]?.blockSize ?? el.getBoundingClientRect().height) ||
      CARD_ESTIMATE;
    if (id) heights.current.set(id, h);
    return h;
  }, []);
  const observeRect = useCallback(
    (
      instance: Virtualizer<HTMLDivElement, Element>,
      cb: Parameters<typeof observeElementRect>[1],
    ) => observeElementRect(instance, (rect) => cb(rect.height === 0 ? FALLBACK_RECT : rect)),
    [],
  );
  const estimateSize = useCallback(() => CARD_ESTIMATE, []);
  const getScrollElement = useCallback(() => scrollRef.current, []);

  // eslint-disable-next-line react-hooks/incompatible-library -- 仮想スクロールの部品の既知の制約（メモ化しない）
  const virt = useVirtualizer({
    count: cards.length,
    getScrollElement,
    estimateSize,
    measureElement,
    overscan: big ? OVERSCAN : Math.max(cards.length, OVERSCAN),
    gap: CARD_GAP,
    paddingStart: COLUMN_PAD,
    paddingEnd: COLUMN_PAD,
    rangeExtractor,
    observeElementRect: observeRect,
    getItemKey,
  });

  // キーボードでつかんでいる間：つかんだカードが入っている列を、そのカードが見える位置へスクロールする
  const activeIndex = activeId ? cards.findIndex((c) => c.id === activeId) : -1;
  useEffect(() => {
    if (followActive && activeIndex >= 0) virt.scrollToIndex(activeIndex, { align: 'auto' });
    // virt は描画ごとに変わるが、位置が変わったときだけ動かせばよい
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followActive, activeIndex]);

  // 置いた・取り消した後：その位置へスクロールし、焦点がカードの外にあれば戻す
  const recentIndex = recent ? cards.findIndex((c) => c.id === recent.id) : -1;
  const recentSeq = recent?.seq;
  useEffect(() => {
    if (!recent || (!recent.focus && !recent.scroll) || recentIndex < 0) return undefined;
    virt.scrollToIndex(recentIndex, { align: 'auto' });
    if (!recent.focus) return undefined;
    let frames = 0;
    let raf = 0;
    const tick = () => {
      const ae = document.activeElement;
      if (ae && ae !== document.body && ae.closest('[data-card-id]')) return;
      const li = scrollRef.current?.querySelector<HTMLElement>(
        `[data-card-id="${CSS.escape(recent.id)}"]`,
      );
      if (li) {
        li.focus({ preventScroll: true });
        return;
      }
      if (++frames < 10) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // 置いたごと（seq が変わったとき）だけ動かす
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentSeq]);

  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-card-id]')?.dataset.cardId;
    setFocusedId(id ?? null);
    onFocusCard(id ?? null);
  };
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setFocusedId(null);
  };

  const items = useMemo(() => cards.map((c) => c.id), [cards]);
  const vItems = virt.getVirtualItems();
  return (
    <SortableContext items={items} strategy={verticalListSortingStrategy}>
      {/* 枠は縦にスクロールでき、キーボードで届くようにカード・ボタンの Tab で足りるので、枠自体は焦点を受けない */}
      <div ref={scrollRef} className="kanban-scroll" onFocus={onFocus} onBlur={onBlur}>
        <ul className="kanban-cards" style={{ height: virt.getTotalSize() }}>
          {vItems.map((vi) => {
            const card = cards[vi.index];
            if (!card) return null;
            return renderCard(card, vi.index, {
              top: vi.start,
              index: vi.index,
              setSize: cards.length,
              measure: virt.measureElement,
              // 自分のカードのときだけ消す（後から開いた別のカードの記録を、前のカードの「閉じた」で消さない）
              onMenuOpenChange: (open) =>
                setMenuId((cur) => (open ? card.id : cur === card.id ? null : cur)),
            });
          })}
        </ul>
      </div>
    </SortableContext>
  );
}
