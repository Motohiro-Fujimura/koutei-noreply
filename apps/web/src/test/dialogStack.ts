/**
 * ダイアログの重なり順（BUG-009）を jsdom で確かめるための道具。
 *
 * Mantine の Modal は、根の要素の CSS 変数 `--mb-z-index` を、覆い（overlay）と枠（inner）の
 * `position: fixed; z-index: var(--mb-z-index)` に使う。どのモーダルも共有のポータル
 * （`[data-mantine-shared-portal-node]`。重なりの文脈を作らない）の中にあるので、
 * 実ブラウザで前面に出るのは「z-index が大きいもの、同じなら DOM の後ろにあるもの」。
 * jsdom は描画しないため、この規則で最前面を求める。
 */

function layerRoot(dialog: Element): HTMLElement | null {
  let el: Element | null = dialog;
  while (el) {
    if (el instanceof HTMLElement && el.style.getPropertyValue('--mb-z-index') !== '') return el;
    el = el.parentElement;
  }
  return null;
}

/** ダイアログ（role="dialog"／"alertdialog" の section）の z-index。モーダルでなければ null */
export function dialogZIndex(dialog: Element): number | null {
  const root = layerRoot(dialog);
  if (!root) return null;
  return Number(root.style.getPropertyValue('--mb-z-index'));
}

/** いま開いているモーダルのダイアログのうち、実ブラウザで最前面に描かれるもの */
export function topmostDialog(): HTMLElement | null {
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="dialog"][aria-modal], [role="alertdialog"][aria-modal]',
    ),
  ).filter((d) => dialogZIndex(d) !== null);
  let top: HTMLElement | null = null;
  for (const d of dialogs) {
    if (!top) {
      top = d;
      continue;
    }
    const z = dialogZIndex(d) ?? 0;
    const topZ = dialogZIndex(top) ?? 0;
    // querySelectorAll は文書の順なので、同じ z-index なら後のもので置き換える
    if (z >= topZ) top = d;
  }
  return top;
}
