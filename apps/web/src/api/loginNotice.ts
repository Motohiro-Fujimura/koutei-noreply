/** ログイン画面に出す案内の種類（設計 4.2・7.1）。遷移の state で渡す。 */
export type LoginNotice =
  'idle' | 'expired' | 'timeout' | 'loggedOut' | 'locked' | 'initialPasswordExpired';

/**
 * セッションのある要求で「サーバーがセッションを削除した」401 を受けたとき（ACCOUNT_LOCKED・
 * INITIAL_PASSWORD_EXPIRED）に、ログイン画面へ渡す案内を覚えておく（設計 5.13・4.2、RV1-005）。
 * 画面は先にその場の文言を出し、続けてログイン画面へ移る。移った先で案内を出し、ここの値は捨てる。
 */
let forced: LoginNotice | null = null;

export function setForcedLoginNotice(notice: LoginNotice | null): void {
  forced = notice;
}

export function getForcedLoginNotice(): LoginNotice | null {
  return forced;
}
