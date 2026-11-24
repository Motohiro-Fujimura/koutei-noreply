/** 複数の TC で使う、画面の操作のまとまり（ログアウト・パスワード変更・TOTP 登録・再認証）。 */
import { randomBytes } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';
import { messages } from './messages.js';
import { decodeBase32, nextTotpCode } from './totp.js';

export function newPassword(): string {
  return `E2e-${randomBytes(10).toString('hex')}-Nw9`;
}

export async function logout(page: Page): Promise<void> {
  await page.getByRole('button', { name: new RegExp(messages.user.menu) }).click();
  await page.getByRole('menuitem', { name: messages.user.logout }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** SCR-04：初期パスワードの変更（現在→新）。 */
export async function submitPasswordChange(
  page: Page,
  current: string,
  next: string,
): Promise<void> {
  await page.locator('input[name="currentPassword"]').fill(current);
  await page.locator('input[name="newPassword"]').fill(next);
  await page.locator('input[name="confirmPassword"]').fill(next);
  await page.getByRole('button', { name: messages.auth.password.submit, exact: true }).click();
}

/** SCR-03：登録コード→セットアップキーの読み取り→確認コード。TOTP の秘密を返す。 */
export async function enrollTotp(
  page: Page,
  loginId: string,
  enrollmentCode: string,
): Promise<Buffer> {
  await expect(page).toHaveURL(/\/mfa\/enroll/);
  await page.locator('input[name="enrollmentCode"]').fill(enrollmentCode);
  await page.getByRole('button', { name: messages.auth.mfaEnroll.next, exact: true }).click();
  const key = page.getByTestId('secret-key');
  await expect(key).toBeVisible();
  const secret = decodeBase32((await key.textContent()) ?? '');
  await page.locator('input[name="code"]').fill(await nextTotpCode(loginId, secret));
  await page.getByRole('button', { name: messages.auth.mfaEnroll.submit, exact: true }).click();
  await expect(page).not.toHaveURL(/\/(login|password|mfa)/);
  return secret;
}

/** 重要な操作の再認証ダイアログ（確認コード）に答える。 */
export async function answerReauth(page: Page, loginId: string, secret: Buffer): Promise<void> {
  // 画面によって role が dialog（ユーザー管理）か alertdialog（確認ダイアログの上に出る CSV 取り込み）
  const dialog = page
    .locator('[role="dialog"], [role="alertdialog"]')
    .filter({ has: page.getByRole('heading', { name: messages.auth.reauth.title }) });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(messages.auth.reauth.code).fill(await nextTotpCode(loginId, secret));
  await dialog.getByRole('button', { name: messages.auth.reauth.submit, exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** 別のブラウザ（別のコンテキスト＝別の Cookie）で新しいページを開く。 */
export async function openOther(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    ...(baseURL === undefined ? {} : { baseURL }),
  });
  const page = await context.newPage();
  return { context, page };
}
