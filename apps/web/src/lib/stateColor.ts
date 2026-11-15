/**
 * 状態の色（詳細設計 画面 8.2）。状態の個数 N と並び順（先頭＝1）で、10スロットから割り当てる。
 * 共有パッケージに `stateColor` が入ったら、そちらの再公開に置き換える（実装メモ W2-3）。
 */
export interface StateColor {
  name: string;
  bg: string;
  tag: string;
  tagInk: string;
}

const GRAY: StateColor = { name: '灰', bg: '#eeeae0', tag: '#6f6759', tagInk: '#fbfaf6' };

const SLOTS: Record<string, StateColor> = {
  A: GRAY,
  B: { name: '黄', bg: '#fbedc9', tag: '#8a5a0b', tagInk: '#fffaf0' },
  C: { name: '青', bg: '#dbe9f5', tag: '#2e6fa3', tagInk: '#f2f8fd' },
  D: { name: '紫', bg: '#e7e0f3', tag: '#6b4fa0', tagInk: '#f7f4fc' },
  E: { name: '緑', bg: '#dcefe0', tag: '#23764a', tagInk: '#f2faf4' },
  F: { name: '橙', bg: '#fbe3d0', tag: '#9a4a14', tagInk: '#fff6ef' },
  G: { name: '桃', bg: '#f6dde6', tag: '#a23a64', tagInk: '#fff5f9' },
  H: { name: '青緑', bg: '#d6eeee', tag: '#1f6f73', tagInk: '#f1fbfb' },
  I: { name: '茶', bg: '#eadfd3', tag: '#75533a', tagInk: '#fdf8f2' },
  J: { name: '石板', bg: '#dfe4ec', tag: '#475a77', tagInk: '#f5f7fb' },
};

const BY_COUNT: Record<number, string> = {
  2: 'AE',
  3: 'ABE',
  4: 'ABCE',
  5: 'ABCDE',
  6: 'ABFCDE',
  7: 'ABFCHDE',
  8: 'ABFGCHDE',
  9: 'ABFGCHDIE',
  10: 'ABFGCHDJIE',
};

/** `order` は 1 から。個数が2〜10の外のときは、近いほうの個数の割り当てを使う。 */
export function stateColor(order: number, count: number): StateColor {
  const n = Math.min(10, Math.max(2, count));
  const letters = BY_COUNT[n] ?? 'ABCDE';
  const letter = letters[Math.min(Math.max(order, 1), letters.length) - 1] ?? 'A';
  return SLOTS[letter] ?? GRAY;
}
