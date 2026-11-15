/** 配列の `from` の要素を `to` の位置へ動かした新しい配列（元は変えない）。範囲外は同じ中身の配列を返す。 */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) {
    return [...list];
  }
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}
