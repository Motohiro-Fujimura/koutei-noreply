/**
 * TC-201 初回ログイン（REQ-001・002・006・058・059）。
 * 管理者が初期パスワードでログイン → パスワード変更を強制 → TOTP 登録（登録コード・セットアップキー・確認コード）→ ダッシュボード。
 * 変更までほかの画面に入れない。登録コードは一回限り。ログアウトできる。
 * 注意：adminFresh を使い切る（再実行は `pnpm e2e:setup` のあと）。
 */
import { apiOf } from '../support/api.js';
import { enrollTotp, logout, newPassword, submitPasswordChange } from '../support/flows.js';
import { messages } from '../support/messages.js';
import { submitLogin, submitMfaCode } from '../fixtures/index.js';
import { expect, test } from '../fixtures/index.js';

test('[TC-201] 管理者の初回ログイン：パスワード変更の強制 → TOTP 登録 → ダッシュボード → ログアウト', async ({
  page,
  accounts,
}) => {
  test.setTimeout(180_000);
  const a = accounts.adminFresh;
  const enrollmentCode = a.enrollmentCode;
  if (enrollmentCode === undefined)
    throw new Error('登録コードがありません。e2e:setup をやり直してください');
  const next = newPassword();

  // 1 初期パスワードでログイン → 初期パスワードの変更画面
  await submitLogin(page, a.loginId, a.password);
  await expect(page).toHaveURL(/\/password/);
  await expect(
    page.getByRole('heading', { level: 1, name: messages.auth.password.titleInitial }),
  ).toBeVisible();

  // 2 変更までほかの画面に入れない（直接の URL でも戻される）。ナビゲーションも出ない
  for (const path of ['/tasks', '/projects', '/admin/users']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/password/);
  }
  await expect(page.getByRole('navigation', { name: messages.nav.label })).toHaveCount(0);

  // 3 パスワードを変更 → 第二要素の登録へ
  await submitPasswordChange(page, a.password, next);
  await expect(page).toHaveURL(/\/mfa\/enroll/);
  await page.goto('/tasks');
  await expect(page).toHaveURL(/\/mfa\/enroll/);

  // 4 登録コード → セットアップキー → 確認コード → ダッシュボード
  const secret = await enrollTotp(page, a.loginId, enrollmentCode);
  await expect(
    page.getByRole('heading', { level: 1, name: messages.dashboard.title }),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: messages.nav.label })).toBeVisible();

  // 5 登録コードは一回限り（登録済みの状態では、同じコードで再び登録を始められない）
  const reuse = await apiOf(page).call('POST', '/auth/mfa/enroll', { enrollmentCode });
  expect(reuse.status).toBeGreaterThanOrEqual(400);

  // 6 ログアウトできる
  await logout(page);
  await expect(page.getByText(messages.auth.notice.loggedOut)).toBeVisible();

  // 7 古い（初期）パスワードは使えない。新しいパスワード＋確認コードで入れる
  await submitLogin(page, a.loginId, a.password);
  await expect(page.getByText(messages.auth.login.failed)).toBeVisible();
  await submitLogin(page, a.loginId, next);
  await submitMfaCode(page, a.loginId, secret);
  await expect(
    page.getByRole('heading', { level: 1, name: messages.dashboard.title }),
  ).toBeVisible();
});
