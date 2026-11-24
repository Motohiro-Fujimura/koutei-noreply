/**
 * TC-246 SCR-03 の表示の切り替え（REQ-059）。
 * 画面幅が狭いとスマートフォン表示になり QR を出さない設計の確認。スマホ単体で登録する人向けの手段
 * （同じ端末の認証アプリで開くボタン・秘密キーの手入力）が使えること。実機での QR の読み取り（TC-245）は人・機材が必要。
 */
import { apiOf } from '../support/api.js';
import { answerReauth, newPassword, openOther, submitPasswordChange } from '../support/flows.js';
import { messages } from '../support/messages.js';
import { decodeBase32, nextTotpCode } from '../support/totp.js';
import { uniq } from '../support/data.js';
import { expect, submitLogin, test } from '../fixtures/index.js';

const u = messages.users;
const m = messages.auth.mfaEnroll;

test.describe('[TC-246] SCR-03 の表示の切り替え', () => {
  test('[TC-246] 広い画面は QR・狭い画面は QR なし（同じ端末の認証アプリで登録するボタン・秘密キーの手入力）', async ({
    page,
    browser,
    baseURL,
    loginAs,
    accounts,
  }) => {
    test.setTimeout(240_000);
    await loginAs(page, 'admin');
    const loginId = `e2e-q${Date.now().toString().slice(-6)}`;
    const name = uniq('E2E_QR');
    const adminSecret = Buffer.from(accounts.admin.totpSecretHex ?? '', 'hex');

    // 管理者を登録（初期パスワードと登録コードを読む）
    await page.goto('/admin/users');
    await page.getByRole('button', { name: u.create }).click();
    const dialog = page.getByRole('dialog', { name: u.dialog.createTitle });
    await dialog.locator('input[name="loginId"]').fill(loginId);
    await dialog.locator('input[name="displayName"]').fill(name);
    await dialog
      .getByLabel(`${u.dialog.role}${messages.auth.form.required}`)
      .selectOption({ label: u.role.admin });
    await dialog.getByRole('button', { name: u.dialog.generate }).click();
    await dialog.getByRole('button', { name: u.dialog.submitCreate, exact: true }).click();
    await page.getByRole('button', { name: u.confirm.adminRun, exact: true }).click();
    const reauth = page.getByRole('dialog', { name: messages.auth.reauth.title });
    try {
      await reauth.waitFor({ state: 'visible', timeout: 3000 });
      await answerReauth(page, accounts.admin.loginId, adminSecret);
    } catch {
      /* 再認証が不要だった */
    }
    const result = page.getByRole('dialog', { name: new RegExp(u.result.title) });
    const password = (await result.getByTestId('result-password').textContent()) ?? '';
    const code = (await result.getByTestId('result-code').textContent()) ?? '';
    await result.getByRole('button', { name: u.result.close }).click();
    void apiOf;

    // 新しい管理者：初期パスワードの変更 → SCR-03（広い画面）
    const o = await openOther(browser, baseURL);
    const p = o.page;
    await submitLogin(p, loginId, password);
    await submitPasswordChange(p, password, newPassword());
    await expect(p).toHaveURL(/\/mfa\/enroll/);
    await p.locator('input[name="enrollmentCode"]').fill(code);
    await p.getByRole('button', { name: m.next, exact: true }).click();
    const key = p.getByTestId('secret-key');
    await expect(key).toBeVisible();
    const qr = p.getByRole('img', { name: m.qrAlt });
    // 広い画面：QR が出る。同じ端末のボタンは出ない
    await expect(qr).toBeVisible();
    await expect(p.getByRole('link', { name: m.phoneApp })).toHaveCount(0);

    // 狭い画面（スマートフォン幅）：QR は出さず、同じ端末の認証アプリで開くボタンと秘密キーが使える
    await p.setViewportSize({ width: 375, height: 812 });
    await expect(qr).toHaveCount(0);
    await expect(p.getByText(m.phoneLead)).toBeVisible();
    const open = p.getByRole('link', { name: m.phoneApp });
    await expect(open).toBeVisible();
    const href = (await open.getAttribute('href')) ?? '';
    console.log('[TC-246] 同じ端末で開くリンク', href.replace(/secret=[^&]+/, 'secret=…'));
    expect(href).toMatch(/^otpauth:\/\/totp\//);
    await expect(key).toBeVisible();
    await expect(p.getByRole('button', { name: m.copyKey })).toBeVisible();
    // 秘密キーの手入力で登録を完了できる（スマホ単体で登録する人の手段）
    const secret = decodeBase32((await key.textContent()) ?? '');
    await p.locator('input[name="code"]').fill(await nextTotpCode(loginId, secret));
    await p.getByRole('button', { name: m.submit, exact: true }).click();
    await expect(p).not.toHaveURL(/\/(login|password|mfa)/);
    await o.context.close();
  });
});
