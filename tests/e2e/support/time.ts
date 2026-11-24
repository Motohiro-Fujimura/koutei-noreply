/**
 * 時間の操作の補助（テスト計画書 5.3）。実時間で通すのは TC-222（60秒）・TC-223（55〜60分）だけで、
 * ほかの境界は次の2層で再現する。
 *
 *  1. ブラウザ側の時計：Playwright の `page.clock`（画面の setTimeout・Date・失効の予告タイマーなど）。
 *  2. サーバー側の時刻：API は DB の列（セッションの last_activity_at、初期パスワードの期限、ロックなど）と
 *     サーバーの時計で判定する。E2E 専用 DB の列を直接書き換えて「時間が経った状態」を作る。
 *     サーバーの時計そのものは操作しない（製品コードを変えない）。
 *
 * 画面の「無操作 60 分で失効」の判定は、サーバー側の last_activity_at が基準。ブラウザの時計だけを進めても
 * サーバーは失効させないので、`ageSessions` でサーバー側も進める。
 */
import type { Page } from '@playwright/test';
import { sql } from './db.js';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;

/** ブラウザの時計を固定した時刻から動かす（時刻の進みは止めない）。ページを開く前に呼ぶ。 */
export async function installBrowserClock(page: Page, at: Date = new Date()): Promise<void> {
  await page.clock.install({ time: at });
}

/** ブラウザの時計を ms だけ進める（タイマーは発火する）。 */
export async function advanceBrowserClock(page: Page, ms: number): Promise<void> {
  await page.clock.fastForward(ms);
}

/**
 * 利用者のセッションを ms だけ「過去に」ずらす（無操作が ms 続いた状態にする）。
 * loginId 省略時は全セッション。戻り値はずらした件数。
 */
export async function ageSessions(ms: number, loginId?: string): Promise<number> {
  const interval = `${Math.round(ms)} milliseconds`;
  const rows = await sql(
    `UPDATE sessions s
        SET last_activity_at = last_activity_at - $1::interval,
            created_at = created_at - $1::interval,
            absolute_expires_at = absolute_expires_at - $1::interval
      WHERE ($2::text IS NULL OR s.user_id = (SELECT id FROM users WHERE login_id = $2))
      RETURNING 1`,
    [interval, loginId ?? null],
  );
  return rows.length;
}

/** 初期パスワードの期限を、ちょうど指定の時刻にする（72 時間の境界。TC-202）。 */
export async function setInitialPasswordExpiry(loginId: string, at: Date): Promise<void> {
  await sql(`UPDATE users SET initial_password_expires_at = $2 WHERE login_id = $1`, [
    loginId,
    at.toISOString(),
  ]);
}

/** ログインの失敗回数・ロックを消す（回数制限の影響を次の試験へ持ち越さない）。 */
export async function clearLoginThrottles(): Promise<void> {
  await sql(`DELETE FROM login_throttles`);
}

/** セッションの再認証の時刻を「ago ミリ秒前」にする（5 分以内なら再認証のダイアログは出ない。E2E 専用 DB のみ）。 */
export async function setReauthAgo(loginId: string, ago: number): Promise<void> {
  await sql(
    `UPDATE sessions SET reauth_at = now() - ($2 || ' milliseconds')::interval
      WHERE user_id = (SELECT id FROM users WHERE login_id = $1)`,
    [loginId, String(Math.round(ago))],
  );
}

/** JST の「今日」から days 日ずらした日付（YYYY-MM-DD）。seed（setup/seed.ts）と試験で共有する。 */
export function jstDate(days: number, now: Date = new Date()): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(now);
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
