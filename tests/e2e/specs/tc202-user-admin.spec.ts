/**
 * TC-202 ユーザー管理・状態遷移（REQ-003・004・006・058・060）。
 * 管理者がユーザーを登録 → 初期パスワードでログイン（72時間以内）→ 無効化 → ログイン拒否 → 再有効化
 * → MFA 初期化 → 次回ログインで再登録。期限切れの初期パスワード（DB の時刻を操作して再現）を拒否。
 */
import type { Locator, Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { makeProject, makeTask, uniq, userId } from '../support/data.js';
import {
  answerReauth,
  enrollTotp,
  newPassword,
  openOther,
  submitPasswordChange,
} from '../support/flows.js';
import { messages } from '../support/messages.js';
import { setInitialPasswordExpiry, setReauthAgo } from '../support/time.js';
import { expect, submitLogin, submitMfaCode, test } from '../fixtures/index.js';

const u = messages.users;

/**
 * 再認証のダイアログが出ていれば答える（管理者への操作で出る）。
 * 再認証のダイアログは role="alertdialog"（設計 5.13）。以前は role="dialog" で探していたため、
 * 出ていても見つけられず、素通りしていた（BUG-009 を見逃した理由の1つ）。
 */
async function answerReauthIfShown(page: Page, loginId: string, secret: Buffer): Promise<void> {
  const dialog = page.getByRole('alertdialog', { name: messages.auth.reauth.title });
  try {
    await dialog.waitFor({ state: 'visible', timeout: 2_500 });
  } catch {
    return;
  }
  await answerReauth(page, loginId, secret);
}

/** 管理者の画面でユーザーを登録し、結果のダイアログから初期パスワード（と登録コード）を読む。 */
async function registerUser(
  page: Page,
  loginId: string,
  displayName: string,
  role: 'admin' | 'member' | 'viewer',
  reauth?: { loginId: string; secret: Buffer },
): Promise<{ password: string; enrollmentCode: string | null }> {
  await page.goto('/admin/users');
  await page.getByRole('button', { name: u.create }).click();
  const dialog = page.getByRole('dialog', { name: u.dialog.createTitle });
  await dialog.locator('input[name="loginId"]').fill(loginId);
  await dialog.locator('input[name="displayName"]').fill(displayName);
  await dialog
    .getByLabel(`${u.dialog.role}${messages.auth.form.required}`)
    .selectOption({ label: u.role[role] });
  await dialog.getByRole('button', { name: u.dialog.generate }).click();
  await dialog.getByRole('button', { name: u.dialog.submitCreate, exact: true }).click();
  if (role === 'admin') {
    // 管理者にする確認（設計 7.14）
    await page.getByRole('button', { name: u.confirm.adminRun, exact: true }).click();
  }
  if (reauth !== undefined) await answerReauthIfShown(page, reauth.loginId, reauth.secret);
  const result = page.getByRole('dialog', { name: new RegExp(u.result.title) });
  await expect(result).toBeVisible();
  const password = (await result.getByTestId('result-password').textContent()) ?? '';
  const code = result.getByTestId('result-code');
  const enrollmentCode = (await code.count()) > 0 ? ((await code.textContent()) ?? '') : null;
  await result.getByRole('button', { name: u.result.close }).click();
  return { password, enrollmentCode };
}

/** 要素の中心に実際に描かれている（最前面の）要素が、その要素の中にあるか（覆われていないか） */
async function isOnTop(locator: Locator): Promise<boolean> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && el.contains(hit);
  });
}

/**
 * 見出し（ダイアログの h2）が一瞬でも DOM に出たかを記録し始める（BUG-010）。
 * 同じ Esc が背面に届くと、破棄の確認が開いて同じ Esc で閉じ、遷移のあとに消えるため、
 * 一定時間後の画面を見るだけでは分からない。返す関数で「出たか」を読む。
 */
async function watchHeading(page: Page, text: string): Promise<() => Promise<boolean>> {
  const key = `__seen_${Date.now()}`;
  await page.evaluate(
    ([k, t]) => {
      const w = window as unknown as Record<string, boolean>;
      w[k!] = false;
      const check = () => {
        for (const h of document.querySelectorAll('h2')) if (h.textContent === t) w[k!] = true;
      };
      check();
      new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
    },
    [key, text],
  );
  return () =>
    page.evaluate((k) => (window as unknown as Record<string, boolean>)[k] === true, key);
}

async function rowMenu(page: Page, displayName: string, action: string): Promise<void> {
  await page.getByRole('button', { name: u.menu(displayName) }).click();
  await page.getByRole('menuitem', { name: action }).click();
}

test.describe('[TC-202] ユーザー管理', () => {
  test('[TC-202] 担当者：登録 → 初期パスワードでログイン → 無効化で拒否（記録は残る）→ 再有効化', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    const id = `e2e-u${Date.now().toString().slice(-6)}`;
    const name = uniq('E2E新人');
    await loginAs(page, 'admin');
    const { password, enrollmentCode } = await registerUser(page, id, name, 'member');
    expect(password.length).toBeGreaterThanOrEqual(12);
    expect(enrollmentCode).toBeNull(); // 担当者には登録コードはない
    await expect(page.getByRole('row', { name: new RegExp(id) })).toBeVisible();

    // 過去の記録：新人が担当のタスクを作っておく（無効化後も残ること）
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2E無効化試験'), []);
    const newId = await userId(id);
    await api.ok('POST', `/projects/${project.id}/members`, { userId: newId });
    await makeTask(api, project.id, { name: '無効化前のタスク', plannedAssigneeId: newId });

    // 初期パスワード（72時間以内）でログイン → 変更画面
    const o1 = await openOther(browser, baseURL);
    await submitLogin(o1.page, id, password);
    await expect(o1.page).toHaveURL(/\/password/);
    await o1.context.close();

    // 管理者が無効化 → ログインできない
    await page.goto('/admin/users');
    await rowMenu(page, name, u.actions.deactivate);
    await page.getByRole('button', { name: u.confirm.deactivateRun, exact: true }).click();
    await expect(page.getByText(u.result.deactivated)).toBeVisible();
    const o2 = await openOther(browser, baseURL);
    await submitLogin(o2.page, id, password);
    await expect(o2.page.getByText(messages.auth.login.failed)).toBeVisible();
    await expect(o2.page).toHaveURL(/\/login/);
    await o2.context.close();

    // 過去のタスク・履歴は残る（一覧に担当者として出る。履歴の登録行も残る）
    await page.goto(`/tasks?project=${project.id}`);
    await expect(page.getByText('無効化前のタスク').first()).toBeVisible();
    await expect(page.getByText(name).first()).toBeVisible();
    const hist = await api.ok<{ items: unknown[] }>('GET', `/projects/${project.id}/history`);
    expect(hist.items.length).toBeGreaterThan(0);

    // 再有効化 → ログインできる（初期パスワードの期限内なので変更画面）
    await page.goto('/admin/users');
    const incl = page.getByLabel(u.includeInactive);
    await incl.click();
    await expect(incl).toBeChecked();
    await rowMenu(page, name, u.actions.activate);
    await expect(page.getByText(u.result.activated)).toBeVisible();
    const o3 = await openOther(browser, baseURL);
    await submitLogin(o3.page, id, password);
    await expect(o3.page).toHaveURL(/\/password/);
    await o3.context.close();
  });

  test('[TC-202] 期限切れの初期パスワードは拒否され、再設定の案内が出る。管理者の再設定で入れる', async ({
    page,
    browser,
    baseURL,
    loginAs,
  }) => {
    const id = `e2e-x${Date.now().toString().slice(-6)}`;
    const name = uniq('E2E期限切れ');
    await loginAs(page, 'admin');
    const { password } = await registerUser(page, id, name, 'member');

    // 境界：期限の1分前はまだ入れる
    await setInitialPasswordExpiry(id, new Date(Date.now() + 60_000));
    const o1 = await openOther(browser, baseURL);
    await submitLogin(o1.page, id, password);
    await expect(o1.page).toHaveURL(/\/password/);
    await o1.context.close();

    // 期限切れ（1秒前に過ぎた）：拒否され、再設定の案内
    await setInitialPasswordExpiry(id, new Date(Date.now() - 1_000));
    const o2 = await openOther(browser, baseURL);
    await submitLogin(o2.page, id, password);
    await expect(o2.page.getByText(messages.auth.login.initialExpired)).toBeVisible();
    await expect(o2.page).toHaveURL(/\/login/);
    await o2.context.close();

    // 管理者の画面でも「期限切れ」と分かる → パスワードの再設定 → 新しい初期パスワードで入れる
    await page.goto('/admin/users');
    await expect(page.getByRole('row', { name: new RegExp(id) })).toContainText(u.password.expired);
    await rowMenu(page, name, u.actions.resetPassword);
    const dialog = page.getByRole('dialog', { name: u.dialog.resetTitle });
    await dialog.getByRole('button', { name: u.dialog.generate }).click();
    await dialog.getByRole('button', { name: u.dialog.submitReset, exact: true }).click();
    const result = page.getByRole('dialog', { name: new RegExp(u.result.title) });
    const password2 = (await result.getByTestId('result-password').textContent()) ?? '';
    await result.getByRole('button', { name: u.result.close }).click();
    const o3 = await openOther(browser, baseURL);
    await submitLogin(o3.page, id, password2);
    await expect(o3.page).toHaveURL(/\/password/);
    await o3.context.close();
  });

  test('[TC-202] 管理者：登録 → TOTP 登録 → 多要素認証の初期化 → 次回ログインで再登録', async ({
    page,
    browser,
    baseURL,
    loginAs,
    accounts,
  }) => {
    test.setTimeout(240_000);
    const id = `e2e-a${Date.now().toString().slice(-6)}`;
    const name = uniq('E2E管理者候補');
    await loginAs(page, 'admin');
    const reauth = {
      loginId: accounts.admin.loginId,
      secret: Buffer.from(accounts.admin.totpSecretHex ?? '', 'hex'),
    };
    const { password, enrollmentCode } = await registerUser(page, id, name, 'admin', reauth);
    if (enrollmentCode === null) throw new Error('管理者の登録コードが表示されませんでした');

    // 新しい管理者が初期パスワードを変更し、TOTP を登録する
    const o1 = await openOther(browser, baseURL);
    await submitLogin(o1.page, id, password);
    await expect(o1.page).toHaveURL(/\/password/);
    const pw = newPassword();
    await submitPasswordChange(o1.page, password, pw);
    await enrollTotp(o1.page, id, enrollmentCode);
    await o1.context.close();

    // 管理者が MFA を初期化（再認証あり）→ 新しい登録コード
    await page.goto('/admin/users');
    await expect(page.getByRole('row', { name: new RegExp(id) })).toContainText(u.mfa.enrolled);
    await rowMenu(page, name, u.actions.resetMfa);
    await page.getByRole('button', { name: u.confirm.resetMfaRun, exact: true }).click();
    await answerReauthIfShown(page, reauth.loginId, reauth.secret);
    const result = page.getByRole('dialog', { name: new RegExp(u.result.title) });
    await expect(result).toBeVisible();
    const code2 = (await result.getByTestId('result-code').textContent()) ?? '';
    await result.getByRole('button', { name: u.result.close }).click();
    expect(code2.replace(/-/g, '')).not.toBe(enrollmentCode.replace(/-/g, ''));

    // 次回ログイン：パスワードのあと、確認コードではなく再登録に進む
    const o2 = await openOther(browser, baseURL);
    await submitLogin(o2.page, id, pw);
    await expect(o2.page).toHaveURL(/\/mfa\/enroll/);
    const secret2 = await enrollTotp(o2.page, id, code2);
    // 以後は新しい秘密の確認コードで入れる
    await o2.page.context().clearCookies();
    await submitLogin(o2.page, id, pw);
    await submitMfaCode(o2.page, id, secret2);
    await expect(o2.page).not.toHaveURL(/\/(login|password|mfa)/);
    await o2.context.close();
  });

  test('[TC-202] 再認証が古い（5 分超）ときの管理者の登録・パスワードの再設定：再認証のダイアログが最前面に出て操作できる（BUG-009）', async ({
    page,
    loginAs,
    accounts,
  }) => {
    test.setTimeout(240_000);
    const id = `e2e-s${Date.now().toString().slice(-6)}`;
    const name = uniq('E2E再認証古い');
    const admin = accounts.admin.loginId;
    const secret = Buffer.from(accounts.admin.totpSecretHex ?? '', 'hex');
    const reauth = page.getByRole('alertdialog', { name: messages.auth.reauth.title });
    const code = reauth.getByLabel(messages.auth.reauth.code);
    const discard = page.getByRole('alertdialog', { name: messages.common.discard.title });
    await loginAs(page, 'admin');
    // 前回の再認証を 10 分前にする（koutei_e2e のみ）。7a の試験は直前のログインで 5 分以内のため、ダイアログが出なかった
    await setReauthAgo(admin, 10 * 60_000);

    // 1) 管理者の登録：登録のダイアログ → 管理者にする確認 → 再認証
    await page.goto('/admin/users');
    await page.getByRole('button', { name: u.create }).click();
    const form = page.getByRole('dialog', { name: u.dialog.createTitle });
    await form.locator('input[name="loginId"]').fill(id);
    await form.locator('input[name="displayName"]').fill(name);
    await form
      .getByLabel(`${u.dialog.role}${messages.auth.form.required}`)
      .selectOption({ label: u.role.admin });
    await form.getByRole('button', { name: u.dialog.generate }).click();
    await form.getByRole('button', { name: u.dialog.submitCreate, exact: true }).click();
    await page.getByRole('button', { name: u.confirm.adminRun, exact: true }).click();

    await expect(reauth).toBeVisible();
    await expect(form).toBeVisible(); // 登録のダイアログは背面に残る
    await expect(code).toBeFocused();
    // 再認証の欄・ボタンが最前面にあり、登録のダイアログの欄は覆われている
    expect(await isOnTop(code)).toBe(true);
    expect(
      await isOnTop(reauth.getByRole('button', { name: messages.auth.reauth.submit, exact: true })),
    ).toBe(true);
    expect(await isOnTop(form.locator('input[name="loginId"]'))).toBe(false);
    // Tab・Shift+Tab は再認証のダイアログの中を回る
    for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      expect(await reauth.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    // Esc は再認証だけを閉じる。登録のダイアログと入力は残り、もう一度押せる
    const discardSeen = await watchHeading(page, messages.common.discard.title);
    await page.keyboard.press('Escape');
    await expect(reauth).toBeHidden();
    await expect(form).toBeVisible();
    await expect(form.locator('input[name="loginId"]')).toHaveValue(id);
    // 同じ Esc が背面の登録のダイアログにも届いていない：破棄の確認が出ない（RVF-030）。
    // 届くとしても少し遅れて出るので、一定時間待ってから見る
    await page.waitForTimeout(800);
    await expect(discard).toHaveCount(0);
    // 破棄の確認が開いて同じ Esc で閉じた（見えないまま消えた）こともない（BUG-010）
    expect(await discardSeen()).toBe(false);
    await expect(form).toBeVisible();
    await expect(form.locator('input[name="loginId"]')).toHaveValue(id);
    await expect(form.locator('input[name="displayName"]')).toHaveValue(name);
    // 焦点は背面のダイアログの送信のボタンへ戻る（body に落ちない。設計 5.13・RVF-015）
    await expect(
      form.getByRole('button', { name: u.dialog.submitCreate, exact: true }),
    ).toBeFocused();
    await form.getByRole('button', { name: u.dialog.submitCreate, exact: true }).click();
    await page.getByRole('button', { name: u.confirm.adminRun, exact: true }).click();
    await expect(reauth).toBeVisible();
    expect(await isOnTop(code)).toBe(true);
    await answerReauth(page, admin, secret);
    const result = page.getByRole('dialog', { name: new RegExp(u.result.title) });
    await expect(result).toBeVisible();
    await expect(result.getByTestId('result-code')).toBeVisible(); // 管理者には登録コード
    await result.getByRole('button', { name: u.result.close }).click();
    await expect(page.getByRole('row', { name: new RegExp(id) })).toBeVisible();

    // 2) パスワードの再設定：再設定のダイアログの上に再認証
    await setReauthAgo(admin, 10 * 60_000);
    await rowMenu(page, name, u.actions.resetPassword);
    const reset = page.getByRole('dialog', { name: u.dialog.resetTitle });
    await reset.getByRole('button', { name: u.dialog.generate }).click();
    await reset.getByRole('button', { name: u.dialog.submitReset, exact: true }).click();
    await expect(reauth).toBeVisible();
    await expect(reset).toBeVisible();
    await expect(code).toBeFocused();
    expect(await isOnTop(code)).toBe(true);
    // 確認を挟まない経路でも、Esc 1 回で閉じるのは再認証だけ。再設定のダイアログは残り、
    // 同じ Esc で破棄の確認が開くこともない（BUG-010）
    const resetDiscardSeen = await watchHeading(page, messages.common.discard.title);
    await page.keyboard.press('Escape');
    await expect(reauth).toBeHidden();
    await page.waitForTimeout(800);
    await expect(discard).toHaveCount(0);
    expect(await resetDiscardSeen()).toBe(false);
    await expect(reset).toBeVisible();
    // 確認を挟まない経路でも、焦点は再設定のダイアログの送信のボタンへ戻る（RVF-025）
    await expect(
      reset.getByRole('button', { name: u.dialog.submitReset, exact: true }),
    ).toBeFocused();
    await reset.getByRole('button', { name: u.dialog.submitReset, exact: true }).click();
    await expect(reauth).toBeVisible();
    expect(await isOnTop(code)).toBe(true);
    await answerReauth(page, admin, secret);
    const result2 = page.getByRole('dialog', { name: new RegExp(u.result.title) });
    await expect(result2.getByTestId('result-password')).toBeVisible();
    await result2.getByRole('button', { name: u.result.close }).click();
  });

  test('[TC-202] 多要素認証の初期化（確認＋古い再認証）：Esc 1 回で閉じるのは再認証だけ。確認は残る（RVF-030）', async ({
    page,
    browser,
    baseURL,
    loginAs,
    accounts,
  }) => {
    test.setTimeout(240_000);
    const id = `e2e-m${Date.now().toString().slice(-6)}`;
    const name = uniq('E2E初期化Esc');
    const admin = accounts.admin.loginId;
    const secret = Buffer.from(accounts.admin.totpSecretHex ?? '', 'hex');
    const reauth = page.getByRole('alertdialog', { name: messages.auth.reauth.title });
    const discard = page.getByRole('alertdialog', { name: messages.common.discard.title });
    await loginAs(page, 'admin');
    const { password, enrollmentCode } = await registerUser(page, id, name, 'admin', {
      loginId: admin,
      secret,
    });
    if (enrollmentCode === null) throw new Error('管理者の登録コードが表示されませんでした');
    // 対象の管理者が TOTP を登録する（初期化は登録済みの利用者に対してだけ）
    const o1 = await openOther(browser, baseURL);
    await submitLogin(o1.page, id, password);
    await submitPasswordChange(o1.page, password, newPassword());
    await enrollTotp(o1.page, id, enrollmentCode);
    await o1.context.close();

    await page.goto('/admin/users');
    await expect(page.getByRole('row', { name: new RegExp(id) })).toContainText(u.mfa.enrolled);
    await setReauthAgo(admin, 10 * 60_000);
    await rowMenu(page, name, u.actions.resetMfa);
    const confirm = page.getByRole('alertdialog', { name: u.confirm.resetMfaTitle(name) });
    const confirmRun = confirm.getByRole('button', { name: u.confirm.resetMfaRun, exact: true });
    await confirmRun.click();
    await expect(reauth).toBeVisible();
    // 確認は背面に残る（送信中の表示。背面は読み上げから外れるので、名前は alertdialog でなく CSS で探す）
    await expect(page.locator('h2', { hasText: u.confirm.resetMfaTitle(name) })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(reauth).toBeHidden();
    await page.waitForTimeout(800);
    // 確認は閉じていない（同じ Esc が確認にも届いていない）。破棄の確認も出ない
    await expect(confirm).toBeVisible();
    await expect(confirmRun).toBeVisible();
    await expect(discard).toHaveCount(0);

    // 確認から続けられる：もう一度［初期化する］→ 再認証 → 結果
    await confirmRun.click();
    await answerReauth(page, admin, secret);
    const result = page.getByRole('dialog', { name: new RegExp(u.result.title) });
    await expect(result.getByTestId('result-code')).toBeVisible();
    await result.getByRole('button', { name: u.result.close }).click();
  });
});
