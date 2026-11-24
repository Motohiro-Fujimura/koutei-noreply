/**
 * E2E の fixture。`import { test, expect } from '../fixtures/index.js'` で使う。
 *  - accounts：試験用アカウント（setup が作ったもの）。
 *  - loginAs(page, key)：画面からログイン（管理者は TOTP の確認まで）。ログイン後の「通常の状態」まで待つ。
 *  - 各テストの前にログインの失敗回数・ロックを消す。
 */
import { expect, test as base, type Cookie, type Page } from '@playwright/test';
import { loadState, type Account, type AccountKey, type SeedState } from '../support/accounts.js';
import { clearLoginThrottles } from '../support/time.js';
import { nextTotpCode } from '../support/totp.js';

export interface E2eFixtures {
  state: SeedState;
  accounts: SeedState['accounts'];
  loginAs: (page: Page, key: AccountKey, options?: { reuse?: boolean }) => Promise<Account>;
  /** ログイン画面で ID・パスワードを送るだけ（その後の画面は呼び出し側が確認する）。 */
  submitLogin: (page: Page, loginId: string, password: string) => Promise<void>;
  /** 各試験の前にログインの回数制限を消す（auto の fixture。RVT7-001）。 */
  _clearThrottles: void;
}

export async function submitLogin(page: Page, loginId: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.locator('input[name="loginId"]').fill(loginId);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
}

/** 管理者の第二要素の確認画面（SCR-02）でコードを送る。 */
export async function submitMfaCode(page: Page, loginId: string, secret: Buffer): Promise<void> {
  await expect(page).toHaveURL(/\/login\/mfa/);
  await page.locator('input[name="code"]').fill(await nextTotpCode(loginId, secret));
  await page.getByRole('button', { name: '確認', exact: true }).click();
}

/** ログイン済みのセッション Cookie（アカウントごと）。TOTP は同じ区間を再利用できず、ログインのたびに最大 30 秒待つため、再利用する。 */
const sessionCookies = new Map<AccountKey, Cookie[]>();

/**
 * 画面からログインする。2回目以降は、同じアカウントのセッション Cookie を再利用して速くする
 * （ログイン自体を試験する TC-201・202 などは `submitLogin` を直接使うか、`{ reuse: false }` を渡す）。
 * 無操作の失効・ログアウトの後は再利用が効かない（ログイン画面に戻る）ので、自動で通常のログインに切り替える。
 */
export async function loginAs(
  page: Page,
  account: Account,
  options: { reuse?: boolean } = {},
): Promise<void> {
  const cached = options.reuse === false ? undefined : sessionCookies.get(account.key);
  if (cached !== undefined) {
    await page.context().addCookies(cached);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    if (!/^\/(login|password|mfa)/.test(new URL(page.url()).pathname)) return;
    await page.context().clearCookies();
  }
  await fullLogin(page, account);
  sessionCookies.set(account.key, await page.context().cookies());
}

/** 試験でセッションを壊した（ログアウト・失効させた）アカウントの再利用を捨てる。 */
export function forgetLogin(key: AccountKey): void {
  sessionCookies.delete(key);
}

async function fullLogin(page: Page, account: Account): Promise<void> {
  await submitLogin(page, account.loginId, account.password);
  if (account.role === 'admin') {
    if (account.totpSecretHex === undefined) {
      throw new Error(
        `${account.key} は TOTP 未登録のため loginAs では入れません（TC-201 の手順で登録）`,
      );
    }
    await submitMfaCode(page, account.loginId, Buffer.from(account.totpSecretHex, 'hex'));
  }
  // 通常の状態（ログイン・パスワード変更・TOTP の画面から出た）まで待つ
  await expect(page).not.toHaveURL(/\/(login|password|mfa)/);
}

export const test = base.extend<E2eFixtures>({
  // 各試験の前にログインの失敗回数・ロックを消す。最上位の test.beforeEach は最初に import した spec にしか効かない
  // （モジュールのキャッシュ。RVT7-001）ため、auto の fixture にして、どの spec でも必ず動かす
  _clearThrottles: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await clearLoginThrottles();
      await use();
    },
    { auto: true },
  ],
  // eslint-disable-next-line no-empty-pattern
  state: async ({}, use) => {
    await use(loadState());
  },
  accounts: async ({ state }, use) => {
    await use(state.accounts);
  },
  loginAs: async ({ accounts }, use) => {
    await use(async (page, key, options) => {
      const account = accounts[key];
      await loginAs(page, account, options);
      return account;
    });
  },
  // eslint-disable-next-line no-empty-pattern
  submitLogin: async ({}, use) => {
    await use(submitLogin);
  },
});

export { expect };
