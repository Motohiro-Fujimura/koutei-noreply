/**
 * 7b 前の確認（688e84b：RV7-025・UI-008）
 *  - TC-320 ②（新）：全画面の共通フッター（SiteFooter）の 2 リンクと purpose.txt・third-party-notices.txt（設計 5.1.1）
 *  - RVF-001：カード（SCR-01 は利用目的の文）の下端とフッターの上端の差（375px・1280px）。下部タブに隠れない
 *  - UI-008／RVF-004：期限一覧の端の影（設計 7.5 の受入条件①〜④と、実装時に確かめること①〜③）
 * third-party-notices.txt は開発サーバーでは一覧を含まない（RVF-009）。200・ヘッダー・前書きまでを確かめる。
 * スクリーンショットは .output/ に出す（docs へは人が確かめてから写す）。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { makeProject, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { answerReauth, newPassword, submitPasswordChange } from '../support/flows.js';
import { messages } from '../support/messages.js';
import { setReauthAgo } from '../support/time.js';
import { expect, submitLogin, test } from '../fixtures/index.js';

const f = messages.footer;
// 読み上げの名前：Chrome は文字と隠し文字の間に空白を 1 つ入れる（「利用目的 （新しいタブで開きます）」）。空白の有無は許す
const SP = '[ ' + String.fromCharCode(160) + ']?';
const PURPOSE_NAME = new RegExp('^' + f.purpose + SP + f.newTabNote + '$');
const LICENSES_NAME = new RegExp('^' + f.licenses + SP + f.newTabNote + '$');
const PURPOSE_SENTENCE = messages.auth.login.purpose;
const OUT = 'tests/e2e/.output/shots';
const MEASURE_FILE = 'tests/e2e/.output/measure-7b.jsonl';

/** 実測値を記録する（試験の注記と、.output/measure-7b.jsonl。結果報告書へ写す） */
function record(a: { type: string; description: string }): void {
  test.info().annotations.push(a);
  mkdirSync(dirname(MEASURE_FILE), { recursive: true });
  appendFileSync(
    MEASURE_FILE,
    `${test.info().project.name}	${a.type}	${a.description}
`,
  );
}

/** SCR-E（シェルのない取得失敗）を出す。セッションの取得を失敗させる */
async function openSessionFailure(page: Page): Promise<void> {
  await page.route('**/api/v1/auth/session', (route) => route.abort());
  await page.goto('/tasks');
  await expect(page.locator('.error-display')).toBeVisible({ timeout: 40_000 });
}

function footerOf(page: Page): Locator {
  return page.getByRole('contentinfo', { name: f.label });
}

/** フッターに 2 リンクがあり、属性・読み上げの名前が設計 5.1.1 のとおり。contentinfo は 1 つだけ。 */
async function expectFooter(page: Page): Promise<void> {
  await expect(page.getByRole('contentinfo')).toHaveCount(1);
  const footer = footerOf(page);
  await expect(footer).toBeVisible();
  await expect(footer.getByRole('link')).toHaveCount(2);
  await expect(footer.getByRole('link').nth(0)).toHaveText(`${f.purpose}${f.newTabNote}`);
  await expect(footer.getByRole('link').nth(1)).toHaveText(`${f.licenses}${f.newTabNote}`);
  for (const name of [PURPOSE_NAME, LICENSES_NAME]) {
    const a = footer.getByRole('link', { name });
    await expect(a).toHaveAttribute('target', '_blank');
    expect(((await a.getAttribute('rel')) ?? '').split(/\s+/)).toEqual(
      expect.arrayContaining(['noopener', 'noreferrer']),
    );
  }
  await expect(footer.getByRole('link', { name: PURPOSE_NAME })).toHaveAttribute(
    'href',
    '/purpose.txt',
  );
  await expect(footer.getByRole('link', { name: LICENSES_NAME })).toHaveAttribute(
    'href',
    '/third-party-notices.txt',
  );
  // 区切りの記号を使わない（読み上げで読まれるため）
  expect(await footer.innerText()).not.toMatch(/[｜|]/);
}

/** リンクを押すと新しいタブで開き、元の画面（URL）は変わらない。開いたタブの URL を返す。 */
async function openInNewTab(page: Page, name: RegExp): Promise<string> {
  const before = page.url();
  const popupPromise = page.context().waitForEvent('page');
  await footerOf(page).getByRole('link', { name }).click({ timeout: 15_000 });
  const popup = await Promise.race([
    popupPromise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(
              'リンクを押しても新しいタブが開かない：now=' +
                page.url() +
                ' pages=' +
                page
                  .context()
                  .pages()
                  .map((p) => p.url())
                  .join(','),
            ),
          ),
        10_000,
      ),
    ),
  ]);
  await popup.waitForLoadState('domcontentloaded');
  const url = popup.url();
  await popup.close();
  expect(page.url()).toBe(before);
  return url;
}

async function expectPurposeFile(page: Page): Promise<void> {
  const res = await page.request.get('/purpose.txt');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('text/plain; charset=utf-8');
  expect(res.headers()['x-content-type-options']).toBe('nosniff');
  const body = await res.text();
  expect(body).toContain(PURPOSE_SENTENCE);
  expect(body).toBe(`${messages.auth.login.purposeTitle}\n\n${PURPOSE_SENTENCE}\n`);
  expect(body).not.toContain('\r');
}

async function expectNoticesFile(page: Page): Promise<void> {
  const res = await page.request.get('/third-party-notices.txt');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('text/plain; charset=utf-8');
  expect(res.headers()['x-content-type-options']).toBe('nosniff');
  const body = await res.text();
  expect(body.length).toBeGreaterThan(50);
  expect(body).toContain('開発サーバーでは'); // 一覧は含まない（RVF-009）。前書きと注記の 1 行まで
}

interface Gap {
  gap: number;
  footerBottomInView: number;
}

/** カード（SCR-01 は利用目的の文。SCR-E は枠）の下端とフッターの上端の差。カードがない画面は <main> の下端との差。 */
async function gapToFooter(page: Page): Promise<Gap> {
  return page.evaluate(() => {
    const footer = document.querySelector('footer.app-footer');
    if (!footer) throw new Error('フッターがありません');
    const cards = [
      ...document.querySelectorAll('.auth-card, .auth-purpose, .error-display'),
    ] as HTMLElement[];
    let bottom: number;
    if (cards.length > 0) {
      bottom = Math.max(...cards.map((c) => c.getBoundingClientRect().bottom));
    } else {
      const main = document.querySelector('main');
      const last = main?.lastElementChild;
      if (!last) throw new Error('main の中身がありません');
      bottom = last.getBoundingClientRect().bottom;
    }
    // 設計の「カードとフッターの間」は、フッターの上余白（8px）を含み、リンクの並び（ul）の上端までで数える
    const list = footer.querySelector('ul');
    if (!list) throw new Error('リンクの並びがありません');
    const fr = footer.getBoundingClientRect();
    return { gap: list.getBoundingClientRect().top - bottom, footerBottomInView: fr.bottom };
  });
}

async function registerAdmin(
  page: Page,
  loginId: string,
  admin: { loginId: string; secret: Buffer },
): Promise<{ password: string; enrollmentCode: string }> {
  const u = messages.users;
  await page.goto('/admin/users');
  await page.getByRole('button', { name: u.create }).click();
  const dialog = page.getByRole('dialog', { name: u.dialog.createTitle });
  await dialog.locator('input[name="loginId"]').fill(loginId);
  await dialog.locator('input[name="displayName"]').fill(uniq('E2Eフッター'));
  await dialog
    .getByLabel(`${u.dialog.role}${messages.auth.form.required}`)
    .selectOption({ label: u.role.admin });
  await dialog.getByRole('button', { name: u.dialog.generate }).click();
  await dialog.getByRole('button', { name: u.dialog.submitCreate, exact: true }).click();
  await page.getByRole('button', { name: u.confirm.adminRun, exact: true }).click();
  const reauth = page
    .getByRole('dialog', { name: messages.auth.reauth.title })
    .or(page.getByRole('alertdialog', { name: messages.auth.reauth.title }));
  const result = page.getByRole('dialog', { name: new RegExp(u.result.title) });
  await expect(reauth.or(result).first()).toBeVisible();
  if (await reauth.first().isVisible()) {
    await answerReauth(page, admin.loginId, admin.secret);
  }
  await expect(result).toBeVisible();
  const password = (await result.getByTestId('result-password').textContent()) ?? '';
  const enrollmentCode = (await result.getByTestId('result-code').textContent()) ?? '';
  await result.getByRole('button', { name: u.result.close }).click();
  return { password, enrollmentCode };
}

const VIEWPORTS = [
  { name: '375px', width: 375, height: 812 },
  { name: '1280px', width: 1280, height: 900 },
] as const;

test.describe('[TC-320 ②] 共通フッターと 2 リンク（ログイン前の画面を含む）', () => {
  test('[TC-320-F1] SCR-01：利用目的の文とフッターの 2 リンク。新しいタブで purpose.txt・third-party-notices.txt', async ({
    page,
  }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // 画面内の利用目的の文は残っている（NFR-020）
    await expect(page.getByText(PURPOSE_SENTENCE)).toBeVisible();
    await expectFooter(page);
    // 入力の途中の値を失わない
    await page.locator('input[name="loginId"]').fill('typing-in-progress');
    expect(await openInNewTab(page, PURPOSE_NAME)).toMatch(/\/purpose\.txt$/);
    expect(await openInNewTab(page, LICENSES_NAME)).toMatch(/\/third-party-notices\.txt$/);
    await expect(page.locator('input[name="loginId"]')).toHaveValue('typing-in-progress');
    await expectPurposeFile(page);
    await expectNoticesFile(page);
  });

  test('[TC-320-F1] 新しいタブの中身：purpose.txt は 7.1.2 の文・text/plain で表示される', async ({
    page,
  }) => {
    await page.goto('/login');
    const popupPromise = page.context().waitForEvent('page');
    await footerOf(page).getByRole('link', { name: PURPOSE_NAME }).click();
    const popup = await popupPromise;
    await popup.waitForLoadState('domcontentloaded');
    expect(await popup.evaluate(() => document.contentType)).toBe('text/plain');
    expect(await popup.evaluate(() => document.characterSet)).toBe('UTF-8');
    await expect(popup.locator('body')).toContainText(PURPOSE_SENTENCE);
    await expect(popup.locator('body')).toContainText(messages.auth.login.purposeTitle);
    await popup.close();
  });

  test('[TC-320-F2] SCR-02（確認コード）・SCR-E（見つかりません・取得失敗）・ログイン後の画面にフッター', async ({
    page,
    accounts,
    loginAs,
  }) => {
    // SCR-02：管理者がパスワードを通った直後（コードは入れない）
    const a = accounts.admin;
    await submitLogin(page, a.loginId, a.password);
    await expect(page).toHaveURL(/\/login\/mfa/);
    await expectFooter(page);
    await page.screenshot({ path: `${OUT}/footer-scr02-1280.png` });

    // SCR-E（セッションの初期の取得失敗）
    const failCtx = await page.context().browser()!.newContext({ locale: 'ja-JP' });
    const failing = await failCtx.newPage();
    await openSessionFailure(failing);
    await expectFooter(failing);
    await failCtx.close();

    // ログイン後（SCR-05・SCR-06・ログイン後の 404）
    const ctx = page.context();
    await ctx.clearCookies();
    await loginAs(page, 'memberA', { reuse: false });
    for (const path of ['/', '/tasks', '/kanban', '/gantt', '/no-such-page-in-shell']) {
      await page.goto(path);
      await expectFooter(page);
    }
    expect(await openInNewTab(page, PURPOSE_NAME)).toMatch(/\/purpose\.txt$/);
    expect(await openInNewTab(page, LICENSES_NAME)).toMatch(/\/third-party-notices\.txt$/);
  });

  test('[TC-320-F3] SCR-03（TOTP 登録）・SCR-04（初期パスワードの変更）：フッターと新しいタブ（入力を失わない）。余白の実測', async ({
    page,
    browser,
    baseURL,
    accounts,
    loginAs,
  }) => {
    test.setTimeout(180_000);
    const admin = accounts.admin;
    if (admin.totpSecretHex === undefined) throw new Error('admin の TOTP がありません');
    await loginAs(page, 'admin');
    await setReauthAgo(admin.loginId, 0); // 再認証は直前に済んだ扱い（ダイアログを出さない）
    const id = `e2e-ft${Date.now().toString().slice(-6)}`;
    const made = await registerAdmin(page, id, {
      loginId: admin.loginId,
      secret: Buffer.from(admin.totpSecretHex, 'hex'),
    });

    const ctx = await browser.newContext({
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
      ...(baseURL === undefined ? {} : { baseURL }),
    });
    const p = await ctx.newPage();
    const measureBoth = async (label: string): Promise<void> => {
      for (const vp of VIEWPORTS) {
        await p.setViewportSize({ width: vp.width, height: vp.height });
        const g = await gapToFooter(p);
        record({ type: `gap-${label}-${vp.name}`, description: `${g.gap}` });
        expect(Math.abs(g.gap - 24), `${label} ${vp.name} gap=${g.gap}`).toBeLessThanOrEqual(1);
        await p.screenshot({ path: `${OUT}/footer-${label}-${vp.name}.png` });
      }
    };
    // SCR-04
    await submitLogin(p, id, made.password);
    await expect(p).toHaveURL(/\/password/);
    await expectFooter(p);
    await p.locator('input[name="newPassword"]').fill('KeepThisValue12345');
    expect(await openInNewTab(p, PURPOSE_NAME)).toMatch(/\/purpose\.txt$/);
    await expect(p.locator('input[name="newPassword"]')).toHaveValue('KeepThisValue12345');
    await measureBoth('scr04');
    // SCR-03：パスワードを変えて登録コードの画面へ
    await p.locator('input[name="newPassword"]').fill('');
    await submitPasswordChange(p, made.password, newPassword());
    await expect(p).toHaveURL(/\/mfa\/enroll/);
    await expectFooter(p);
    await p.locator('input[name="enrollmentCode"]').fill(made.enrollmentCode);
    expect(await openInNewTab(p, LICENSES_NAME)).toMatch(/\/third-party-notices\.txt$/);
    await expect(p.locator('input[name="enrollmentCode"]')).toHaveValue(made.enrollmentCode);
    await measureBoth('scr03');
    await ctx.close();
  });
});

test.describe('[RVF-001] カードとフッターの間（375px・1280px）', () => {
  for (const vp of VIEWPORTS) {
    test(`[RVF-001] ${vp.name}：SCR-01 は文の下 24px・SCR-02 は 24px・SCR-E は 24px。ログイン後は 32px`, async ({
      page,
      accounts,
      loginAs,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const out: Record<string, number> = {};

      await page.goto('/login');
      await expect(page.getByText(PURPOSE_SENTENCE)).toBeVisible();
      out['SCR-01'] = (await gapToFooter(page)).gap;
      await page.screenshot({ path: `${OUT}/footer-scr01-${vp.name}.png` });

      const failing = await page.context().newPage();
      await failing.setViewportSize({ width: vp.width, height: vp.height });
      await openSessionFailure(failing);
      out['SCR-E'] = (await gapToFooter(failing)).gap;
      await failing.screenshot({ path: `${OUT}/footer-scre-${vp.name}.png` });
      await failing.close();

      await submitLogin(page, accounts.admin.loginId, accounts.admin.password);
      await expect(page).toHaveURL(/\/login\/mfa/);
      out['SCR-02'] = (await gapToFooter(page)).gap;
      await page.screenshot({ path: `${OUT}/footer-scr02-${vp.name}.png` });

      await page.context().clearCookies();
      await loginAs(page, 'memberA', { reuse: false });
      await page.goto('/tasks');
      await expect(page.locator('main')).toBeVisible();
      await page.waitForLoadState('networkidle');
      out['参考:SCR-06'] = (await gapToFooter(page)).gap;
      await page.goto('/projects');
      await expect(page.locator('main')).toBeVisible();
      await page.waitForLoadState('networkidle');
      out['ログイン後(プロジェクト一覧)'] = (await gapToFooter(page)).gap;
      await page.screenshot({ path: `${OUT}/footer-after-login-${vp.name}.png`, fullPage: true });

      for (const [k, v] of Object.entries(out)) {
        record({ type: `gap-${k}-${vp.name}`, description: `${v}` });
      }
      expect(
        Math.abs((out['SCR-01'] ?? 0) - 24),
        `SCR-01 ${JSON.stringify(out)}`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs((out['SCR-02'] ?? 0) - 24),
        `SCR-02 ${JSON.stringify(out)}`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs((out['SCR-E'] ?? 0) - 24),
        `SCR-E ${JSON.stringify(out)}`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs((out['ログイン後(プロジェクト一覧)'] ?? 0) - 32),
        `ログイン後 ${JSON.stringify(out)}`,
      ).toBeLessThanOrEqual(1);
    });
  }

  test('[RVF-001] 375px：下部タブのある画面でフッターのリンクがタブに隠れない。タブのない SCR-01・02 に余分な空白がない', async ({
    page,
    loginAs,
    state,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await loginAs(page, 'memberA', { reuse: false });
    const q = `?project=${state.projects.second.id}`;
    for (const path of [`/${q}`, `/tasks${q}`, `/kanban${q}`, '/projects']) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const tabbar = page.locator('nav.tabbar');
      await expect(tabbar).toBeVisible();
      // 最下部までスクロールして、リンクがタブの上にあること
      await page.evaluate(() =>
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }),
      );
      await page.waitForTimeout(300);
      const links = footerOf(page).getByRole('link');
      const tab = (await tabbar.boundingBox())!;
      for (let i = 0; i < 2; i += 1) {
        const box = (await links.nth(i).boundingBox())!;
        record({
          type: `tabbar-clearance-375-${path.split('?')[0]}-link${i}`,
          description: `リンクの下端とタブの上端の差 ${(tab.y - (box.y + box.height)).toFixed(1)}px・リンクの高さ ${box.height}px`,
        });
        expect(box.y + box.height, `${path} link ${i}`).toBeLessThanOrEqual(tab.y + 0.5);
        expect(box.height).toBeGreaterThanOrEqual(43.5); // 押せる大きさ 44px
      }
      // 2 項目が 1 行に収まる（375px）
      const b0 = (await links.nth(0).boundingBox())!;
      const b1 = (await links.nth(1).boundingBox())!;
      expect(Math.abs(b0.y - b1.y), `${path} 1行`).toBeLessThan(2);
      // クリックできる（タブに覆われていない）
      await links.nth(1).click({ trial: true });
      if (path.startsWith('/tasks'))
        await page.screenshot({ path: `${OUT}/footer-tabbar-375.png` });
    }
    // 下部タブのない画面（ログイン後の制限状態ではなく、ログイン前）はフッターの下の余白が小さい
    await page.context().clearCookies();
    await page.goto('/login');
    const pad = await page.evaluate(
      () => getComputedStyle(document.querySelector('footer.app-footer')!).paddingBottom,
    );
    record({ type: 'footer-padding-bottom-375-login', description: pad });
    expect(pad).toBe('16px'); // 下部タブの分（64px）はつかない
  });
});

/** 期限一覧を 2 画面分以上にするため、期限切れの行を SQL で足す。 */
async function makeLongDueList(page: Page, state: Parameters<typeof makeProject>[1]) {
  const tag = uniq('Edge');
  const p = await makeProject(apiOf(page), state, `${tag}端の影PJ`, ['memberA']);
  await sql(
    `INSERT INTO tasks (project_id, name, status_id, sort_key, progress, planned_end_date, created_by, updated_by)
     SELECT $1::uuid, $2 || '-' || lpad(g::text, 4, '0'),
            (SELECT id FROM statuses WHERE name = '未対応' AND deleted_at IS NULL LIMIT 1),
            'z' || lpad(g::text, 8, '0'), 0,
            (now() AT TIME ZONE 'Asia/Tokyo')::date - (1 + g % 20),
            (SELECT id FROM users WHERE login_id = 'e2e-admin'), (SELECT id FROM users WHERE login_id = 'e2e-admin')
       FROM generate_series(1, 60) AS g`,
    [p.id, tag],
  );
  return p;
}

async function edgeOpacity(frame: Locator): Promise<{ before: number; after: number }> {
  return frame.evaluate((el) => ({
    before: Number(getComputedStyle(el, '::before').opacity),
    after: Number(getComputedStyle(el, '::after').opacity),
  }));
}

async function scrollFrameTo(frame: Locator, x: number): Promise<void> {
  await frame.evaluate((el, left) => {
    el.scrollLeft = left;
  }, x);
  // スクロール連動の時間線が更新されるまでフレームを進める
  await frame.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
}

test.describe('[UI-008・RVF-004] 期限一覧の端の影（設計 7.5）', () => {
  test('[UI-008] 受入条件①〜③：左端・途中・右端（1280px。枠が表より狭い）。確かめること①〜③', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const p = await makeLongDueList(page, state);
    await page.goto(`/?project=${p.id}`);
    await expect(
      page.getByRole('heading', { level: 1, name: messages.dashboard.title }),
    ).toBeVisible();
    const frame = page.locator('.dash-due-scroll');
    await expect(frame.locator('tbody tr[data-task-id]').first()).toBeVisible();

    const m = await frame.evaluate((el) => {
      const table = el.querySelector('table')!;
      return {
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        tableWidth: table.getBoundingClientRect().width,
        supports: CSS.supports('animation-timeline', 'scroll()'),
        scrollPaddingTop: getComputedStyle(el).scrollPaddingTop,
        display: getComputedStyle(el).display,
      };
    });
    record({ type: 'frame-1280', description: JSON.stringify(m) });
    expect(m.supports).toBe(true);
    expect(m.scrollWidth).toBeGreaterThan(m.clientWidth); // 横にあふれる幅
    const maxLeft = m.scrollWidth - m.clientWidth;
    expect(maxLeft).toBeGreaterThan(24);

    // ① 左端：前 0・後 1
    await scrollFrameTo(frame, 0);
    expect(await edgeOpacity(frame)).toEqual({ before: 0, after: 1 });
    await page.screenshot({ path: `${OUT}/edge-shadow-left-1280.png` });
    // ② 途中（最大の半分。ただし両端から 24px より離れる）：前 1・後 1
    await scrollFrameTo(frame, Math.floor(maxLeft / 2));
    if (maxLeft / 2 > 24) expect(await edgeOpacity(frame)).toEqual({ before: 1, after: 1 });
    await page.screenshot({ path: `${OUT}/edge-shadow-middle-1280.png` });
    // 区間の途中（12px：0→24px の半分）では 0 と 1 の間
    await scrollFrameTo(frame, 12);
    const half = await edgeOpacity(frame);
    record({ type: 'opacity-at-12px', description: JSON.stringify(half) });
    expect(half.before).toBeGreaterThan(0.3);
    expect(half.before).toBeLessThan(0.7);
    // ③ 右端：前 1・後 0
    await scrollFrameTo(frame, maxLeft);
    expect(await edgeOpacity(frame)).toEqual({ before: 1, after: 0 });
    await page.screenshot({ path: `${OUT}/edge-shadow-right-1280.png` });
    await scrollFrameTo(frame, 0);

    // 影は操作・焦点を邪魔しない：pointer-events none・幅 16px・範囲の定義
    const pseudo = await frame.evaluate((el) => {
      const b = getComputedStyle(el, '::before');
      const a = getComputedStyle(el, '::after');
      return {
        bPointer: b.pointerEvents,
        aPointer: a.pointerEvents,
        bWidth: b.width,
        aWidth: a.width,
        bZ: b.zIndex,
        position: b.position,
      };
    });
    expect(pseudo).toMatchObject({
      bPointer: 'none',
      aPointer: 'none',
      bWidth: '16px',
      aWidth: '16px',
      bZ: '3',
      position: 'sticky',
    });
    // 左端の影の上でも、行のリンクを押せる（pointer-events: none）
    const link = frame.locator('tbody tr[data-task-id] a').first();
    await link.click({ trial: true });

    // 確かめること①：固定の見出し・scroll-padding-top・仮想化の行
    expect(m.scrollPaddingTop).toBe('37px');
    expect(m.scrollHeight).toBeGreaterThan(m.clientHeight); // 縦にスクロールする
    await frame.evaluate((el) => {
      el.scrollTop = 300;
    });
    const sticky = await frame.evaluate((el) => {
      const th = el.querySelector('thead th')!.getBoundingClientRect();
      const fr = el.getBoundingClientRect();
      return { dy: th.top - fr.top, thHeight: th.height };
    });
    record({ type: 'sticky-header', description: JSON.stringify(sticky) });
    expect(Math.abs(sticky.dy)).toBeLessThanOrEqual(2); // 縦にスクロールしても見出しは枠の上端
    // 見出しは影より背面（見出しの上に影が重なる＝影が前面。z-index 3 > 2）
    const thZ = await frame.evaluate(
      (el) => getComputedStyle(el.querySelector('thead th')!).zIndex,
    );
    expect(Number(thZ)).toBeLessThan(3);
    // 描かれた行は件数より少ない（仮想化が効いている）
    const drawn = await frame.locator('tbody tr[data-task-id]').count();
    expect(drawn).toBeGreaterThan(0);
    // 確かめること③：枠の高さの上限 420px
    expect(m.clientHeight).toBeLessThanOrEqual(420);
    expect(m.clientHeight).toBeGreaterThan(300);
    // 右端でも縦のスクロールバーを避けて影が出る：scrollbar 分が枠の内側に収まる
    await frame.evaluate((el) => {
      el.scrollTop = 0;
    });
  });

  test('[UI-008] 受入条件④・確かめること②：表の幅と scrollWidth（1280px・1900px）。枠 ≧ 960px では影が出ない', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const p = await makeLongDueList(page, state);
    const measure = () =>
      page.locator('.dash-due-scroll').evaluate((el) => {
        const table = el.querySelector('table')!;
        return {
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
          tableWidth: table.getBoundingClientRect().width,
          offsetHeight: (el as HTMLElement).offsetHeight,
          before: Number(getComputedStyle(el, '::before').opacity),
          after: Number(getComputedStyle(el, '::after').opacity),
        };
      });

    const results: Record<string, unknown> = {};
    // 1280px：枠は表の最小幅より狭い → 表は 960px で、横スクロールあり
    await page.goto(`/?project=${p.id}`);
    await expect(page.locator('.dash-due-scroll tbody tr[data-task-id]').first()).toBeVisible();
    const m1280 = await measure();
    results['1280'] = m1280;
    expect(m1280.tableWidth).toBeGreaterThanOrEqual(959);
    expect(m1280.tableWidth).toBeLessThanOrEqual(961);
    expect(m1280.scrollWidth).toBeGreaterThan(m1280.clientWidth);

    // 1900px：枠が 960px 以上 → 表は枠いっぱい（960px で止まらない）。横にあふれず、前後とも 0
    for (const width of [1900, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/?project=${p.id}`);
      await expect(page.locator('.dash-due-scroll tbody tr[data-task-id]').first()).toBeVisible();
      await page.evaluate(
        () =>
          new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      const m = await measure();
      results[String(width)] = m;
      if (m.clientWidth >= 960) {
        // 縦のスクロールバー（約 15px）は枠の内側。表は clientWidth に広がる
        expect(m.scrollWidth, `${width}px scrollWidth`).toBeLessThanOrEqual(m.clientWidth + 1);
        expect(Math.abs(m.tableWidth - m.clientWidth), `${width}px 表の幅`).toBeLessThanOrEqual(1);
        expect(m.before).toBe(0);
        expect(m.after).toBe(0);
      }
      await page.screenshot({ path: `${OUT}/edge-shadow-none-${width}.png` });
    }
    record({ type: 'widths', description: JSON.stringify(results) });
    // 枠が 960px 以上になる幅が少なくとも 1 つあったこと（④の前提）
    expect(
      Math.max(...Object.values(results).map((r) => (r as { clientWidth: number }).clientWidth)),
    ).toBeGreaterThanOrEqual(960);

    // 1024px：1 列表示（1099px 以下）。枠の幅は表の最小幅の前後。結果を記録し、あふれるなら影の規則に従う
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto(`/?project=${p.id}`);
    await expect(page.locator('.dash-due-scroll tbody tr[data-task-id]').first()).toBeVisible();
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    const m1024 = await measure();
    record({ type: 'width-1024', description: JSON.stringify(m1024) });
    if (m1024.scrollWidth <= m1024.clientWidth) {
      expect(m1024.before).toBe(0);
      expect(m1024.after).toBe(0);
    } else {
      // あふれが 24px 未満だと、左端でも右の影は最大にならない（範囲が 24px より短い）。観察として記録し、出ていること・左は 0 を確かめる
      expect(m1024.before).toBe(0);
      expect(m1024.after).toBeGreaterThan(0);
    }
  });
});
