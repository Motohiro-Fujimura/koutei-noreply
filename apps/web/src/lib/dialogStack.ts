import { useEffect, useId, useSyncExternalStore } from 'react';

/**
 * 開いているダイアログの一覧と、最前面の判定（設計 5.12.2。RVF-016）。
 *
 * Mantine 9.8 の Modal は、`closeOnEscape` が有効なものが複数開いていると、Esc 1 回ですべて閉じる。
 * 「Esc は最前面の 1 つだけを閉じる」を、ここ 1 か所で決める。最前面は、段（layers.ts の z-index）が
 * 大きいもの、同じ段なら後から開いたもの（同じ共有のポータルでは、DOM の後ろが前に描かれる）。
 * ダイアログの側は他のダイアログを知らず、`useDialogEscape` の結果だけを使う（AppModal が行う）。
 */
interface Entry {
  id: string;
  layer: number;
  seq: number;
}

let entries: Entry[] = [];
let seq = 0;
const listeners = new Set<() => void>();
let topId: string | null = null;

/**
 * Esc の keydown を配っている間は、最前面を変えない（BUG-010。RVF-030）。
 *
 * Mantine は開いている Modal ごとに window へ capture の keydown のリスナーを付け、登録した順に呼ぶ。
 * 実ブラウザは、リスナーを 1 つ呼ぶたびにマイクロタスクを処理するので、前面のリスナーが `onClose` を
 * 呼ぶと、React がその場で描画と effect を流し、登録の解除で背面が最前面に変わる。前面のリスナーが
 * 背面より先に登録されていると（画面を開いた時点で設置される再認証が、後から開いた確認の上にあるとき）、
 * 背面のリスナーが同じ Esc を受けて閉じてしまう。そこで、Esc の配り始めから次のタスクまでは、最前面の
 * 更新（emit）を保留し、次のタスク（`setTimeout(0)`）で反映する。このリスナーはモジュールを読んだ時点で
 * 付くので、どの Modal・Drawer のものより先に呼ばれる。この順は、AppModal・AppDrawer がこのモジュールを読み、
 * Mantine の Modal・Drawer が必ずこの 2 つを通ること（eslint の no-restricted-imports で直接の import と
 * Root・Base・Stack 系を止めている。設計 5.12.1 の決まり 5）を前提にする。抜け道があると、そのダイアログの
 * リスナーが先に呼ばれ、この保留が効かなくなる。
 * 保留するのは、その Esc を配っている間（`eventPhase` が NONE でない間）だけ。配り終えた後の更新は
 * タイマーを待たずに反映する（タイマーが遅れても、偽のタイマーの試験でも、最前面が古いまま残らない）。
 */
let escapeEvent: Event | null = null;
let pendingEmit = false;

function flushPending() {
  escapeEvent = null;
  if (!pendingEmit) return;
  pendingEmit = false;
  emit();
}

if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      // 前の Esc の保留が残っていれば（キーの連打で、タイマーより先に次の Esc が来たとき）、先に反映する
      flushPending();
      escapeEvent = event;
      setTimeout(flushPending, 0);
    },
    { capture: true },
  );
}

function emit() {
  if (escapeEvent && escapeEvent.eventPhase !== Event.NONE) {
    pendingEmit = true;
    return;
  }
  escapeEvent = null;
  pendingEmit = false;
  let top: Entry | null = null;
  for (const e of entries) {
    if (!top || e.layer > top.layer || (e.layer === top.layer && e.seq > top.seq)) top = e;
  }
  topId = top ? top.id : null;
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** いま最前面のダイアログの id（試験用にも公開） */
export function topmostDialogId(): string | null {
  return topId;
}

/**
 * ダイアログの開閉を登録し、いま最前面かを返す。`opened` が false の間は登録しない。
 * @param layer そのダイアログの段（z-index。layers.ts の定数）
 */
export function useDialogEscape(opened: boolean, layer: number): boolean {
  const id = useId();
  useEffect(() => {
    if (!opened) return;
    entries = [...entries, { id, layer, seq: ++seq }];
    emit();
    return () => {
      entries = entries.filter((e) => e.id !== id);
      emit();
    };
  }, [opened, layer, id]);
  const top = useSyncExternalStore(
    subscribe,
    () => topId,
    () => null,
  );
  // 登録の前（開いた直後の 1 描画）は、ほかにダイアログがなければ最前面として扱う
  return top === id || (opened && top === null);
}

/** 最前面のダイアログの id を読む（開閉に追従する。名札など、ダイアログと同時に出さない部品が使う） */
export function useTopmostDialogId(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => topId,
    () => null,
  );
}
