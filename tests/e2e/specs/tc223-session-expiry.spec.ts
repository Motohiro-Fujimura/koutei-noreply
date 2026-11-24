/**
 * TC-223 無操作の失効（REQ-002、NFR-009）。
 *  - 短縮版（DB の時刻を操作）：サーバー側の最後の操作を 56 分前にずらし、20 秒ごとの同期で予告が出て、60 分で失効する
 *  - 実時間版（70 分放置）：55 分で予告・60 分で失効・背景の取り直し（同期）で期限が延びないこと（RV4-001・020）
 *    実時間版は `pnpm e2e -g "TC-223 実時間"` で単独で実行する（約 72 分。他の試験と同じ DB・ポートを使うので同時に動かさない）。
 */
import { messages } from '../support/messages.js';
import { advanceBrowserClock, ageSessions, installBrowserClock } from '../support/time.js';
import { expect, test } from '../fixtures/index.js';

const ex = messages.auth.expiry;
const REAL_TIME = process.env['E2E_REAL_TIME'] === '1';

test.describe('[TC-223] 無操作の失効', () => {
  test('[TC-223] 短縮版：ブラウザの時計とサーバーの時刻を進めて、予告（残り 5 分）→ 失効 → ログイン画面', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await installBrowserClock(page);
    await loginAs(page, 'memberB', { reuse: false });
    await page.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(page.getByRole('table', { name: messages.tasks.list.tableLabel })).toBeVisible();

    // 56 分たつ：画面の時計（20 秒ごとの同期の発火を含む）とサーバー側の最後の操作の時刻を同じだけ進める
    const loginId = state.accounts.memberB.loginId;
    expect(await ageSessions(56 * 60_000, loginId)).toBeGreaterThan(0);
    await advanceBrowserClock(page, 56 * 60_000);
    const dialog = page.getByRole('alertdialog', { name: ex.idleTitle });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toContainText(ex.idleBody);
    // さらに 5 分（計 61 分）：同期では延びず、失効してログイン画面へ
    expect(await ageSessions(5 * 60_000, loginId)).toBeGreaterThan(0);
    await advanceBrowserClock(page, 5 * 60_000);
    await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
    await expect(page.getByText(messages.auth.notice.idle)).toBeVisible();
    // 失効後の操作：保存した URL を開いてもログイン画面（戻り先つき）で、API も 401
    await page.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(page).toHaveURL(/\/login/);
    const api = await page.context().request.get('/api/v1/tasks');
    expect(api.status()).toBe(401);
  });

  test('[TC-223 実時間] 70 分放置：55 分で予告・60 分で失効・同期で延びない', async ({
    page,
    loginAs,
    state,
  }) => {
    test.skip(!REAL_TIME, '実時間版は E2E_REAL_TIME=1 のときだけ実行（約 72 分）');
    test.setTimeout(80 * 60_000);
    await loginAs(page, 'viewer', { reuse: false });
    await page.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(page.getByRole('table', { name: messages.tasks.list.tableLabel })).toBeVisible();
    let syncCalls = 0;
    page.on('request', (r) => {
      if (r.url().includes('/api/v1/sync')) syncCalls++;
    });
    const t0 = Date.now();
    const sec = () => Math.round((Date.now() - t0) / 1000);

    // 54 分まではログイン中のまま（操作なし。同期だけが走る）
    await page.waitForTimeout(54 * 60_000);
    await expect(page.getByRole('alertdialog', { name: ex.idleTitle })).toHaveCount(0);
    // 55 分の前後（〜56 分）で予告が出る
    await expect(page.getByRole('alertdialog', { name: ex.idleTitle })).toBeVisible({
      timeout: 3 * 60_000,
    });
    const warnAt = sec();
    // 60 分で失効 → ログイン画面（案内つき）
    await expect(page).toHaveURL(/\/login/, { timeout: 8 * 60_000 });
    const expiredAt = sec();
    await expect(page.getByText(messages.auth.notice.idle)).toBeVisible();
    // 70 分まで置いたあと、保存した URL を開く → ログイン画面。API も 401
    await page.waitForTimeout(Math.max(0, 70 * 60_000 - (Date.now() - t0)));
    await page.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(page).toHaveURL(/\/login/);
    expect((await page.context().request.get('/api/v1/tasks')).status()).toBe(401);

    test.info().annotations.push(
      { type: 'TC-223 予告', description: `${warnAt} 秒（約 ${(warnAt / 60).toFixed(1)} 分）` },
      {
        type: 'TC-223 失効',
        description: `${expiredAt} 秒（約 ${(expiredAt / 60).toFixed(1)} 分）`,
      },
      { type: 'TC-223 同期の回数', description: `${syncCalls} 回` },
    );
    console.log(`[TC-223 実時間] 予告 ${warnAt} 秒・失効 ${expiredAt} 秒・同期 ${syncCalls} 回`);
    expect(warnAt).toBeGreaterThanOrEqual(54 * 60);
    expect(warnAt).toBeLessThanOrEqual(57 * 60);
    expect(expiredAt).toBeGreaterThanOrEqual(59 * 60);
    expect(expiredAt).toBeLessThanOrEqual(62 * 60);
    expect(syncCalls).toBeGreaterThan(100); // 20 秒ごとの同期が 60 分間続いても期限は延びなかった
  });
});
