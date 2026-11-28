import { getDefaultZIndex } from '@mantine/core';

/**
 * ダイアログ（Mantine の Modal）の重なり順（BUG-009）。
 *
 * Mantine の Modal はどれも既定の z-index（200）で、同じ共有のポータルに入るため、同じ値なら
 * DOM の後ろにあるものが前面に出る。再認証のダイアログ（useReauth）は画面を開いた時点で
 * 設置されるので、あとから開いた登録・確認のダイアログの背面に隠れていた。
 * 別のダイアログの上に重ねて出るものは、ここで決めた値を明示する。
 *
 * - ふつうのダイアログ（入力・確認・結果・競合・破棄の確認）：既定の 200
 * - 再認証のダイアログ：開いているどのダイアログ（確認・入力）より前（設計 5.13）
 * - ログイン期限の予告：再認証を含むどのダイアログより前（設計 5.8。放っておくとログアウトする）
 *
 * 浮動の部品（メニュー・選択肢の一覧・ツールチップ 300）と通知（300）は、これらより前のまま。
 */
export const Z_DIALOG = getDefaultZIndex('modal');
export const Z_REAUTH_DIALOG = Z_DIALOG + 10;
export const Z_SESSION_WARNING = Z_DIALOG + 20;

/** 浮動の部品（メニュー・選択肢の一覧・ツールチップ）と通知。すべてのダイアログより前（RVF-018） */
export const Z_FLOATING = getDefaultZIndex('popover');
