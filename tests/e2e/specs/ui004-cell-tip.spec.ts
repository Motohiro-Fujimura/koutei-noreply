/**
 * UI-004：SCR-05 期限一覧の名札（設計 7.5 ②・5.12.2・8.4）の実ブラウザでの確認
 * （レビュー記録_UI-004_コード 6.3：合格の条件の E2E）。
 *  - (a) Tab で見える範囲の外の行（15 行目以降）まで進むたびに、名札がそのセルの全文で、セルに付いて出ている（RVF-105）
 *  - (b) マウスをセルから名札の上へ動かしても名札が残り、名札の外へ出ると消える（RVF-106・WCAG 1.4.13）
 *  - 余力の 3 点：狭い幅（768px）で横に隠れた列、画面の下の端（上に出る）、名札が出たままダイアログが開いたら消える（RVF-120）
 *  - 省略されていないセルには出ない（RVF-111）
 * 通常の E2E に入れる理由：これは回帰の試験（Tab でのスクロール・dialogStack・AppModal の変更で壊れる）で、
 * 専用の設定を要する ST-07（画面の幅の測定）の対象ではないため。ST-07 は名札の「見え方の記録」だけを更新する。
 * (c)（TC-320 の端の影の 4 つの状態）は tc320-footer-edge-shadow.spec.ts がそのまま受け持つ。
 */
import type { Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { makeProject, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { messages } from '../support/messages.js';
import { advanceBrowserClock, ageSessions, installBrowserClock } from '../support/time.js';
import { expect, test } from '../fixtures/index.js';

// 発注者への確認用の動画（tests/e2e/.output/ の下。Git に入らない）。写るのは試験用のデータだけ
// ffmpeg（playwright install ffmpeg）が入っている PC で E2E_VIDEO=1 のときだけ撮る
test.use({ video: process.env['E2E_VIDEO'] === '1' ? 'on' : 'off' });

const TIP = '[data-testid="dash-cell-tip"]';
const LONG = 'とても長いタスク名を試験用に付けて名札の全文表示を確かめるための行です';
const SHORT_NAME = '短い名';

/** 画像（docs/07_test/img/。Chrome のときだけ。試験用のデータだけが写る。ログイン画面は撮らない） */
async function shot(page: Page, name: string): Promise<void> {
  if (test.info().project.name !== 'chrome') return;
  await page.waitForTimeout(200);
  await page.screenshot({ path: `docs/07_test/img/7b前-ui004-${name}.png` });
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface TipInfo {
  text: string;
  box: Box;
  fits: boolean;
}

/** 名札の状態（出ていなければ null）。 */
async function tipInfo(page: Page): Promise<TipInfo | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      text: el.textContent ?? '',
      box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
      fits: el.scrollWidth <= el.clientWidth + 1,
    };
  }, TIP);
}

/** 焦点のある要素の、セル（td[data-tip]）の全文・位置・行の番号・枠のスクロール量。 */
async function focusInfo(page: Page): Promise<{
  tag: string;
  tip: string | null;
  box: Box | null;
  rowIndex: number;
  scrollTop: number;
  scrollLeft: number;
}> {
  return page.evaluate(() => {
    const a = document.activeElement;
    const td = a?.closest<HTMLElement>('td[data-tip]') ?? null;
    const r = td?.getBoundingClientRect();
    const fr = document.querySelector('.dash-due-scroll');
    return {
      tag: a?.tagName ?? '',
      tip: td?.dataset['tip'] ?? null,
      box: r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null,
      rowIndex: Number(a?.closest('tr[data-index]')?.getAttribute('aria-rowindex') ?? '0'),
      scrollTop: fr?.scrollTop ?? 0,
      scrollLeft: fr?.scrollLeft ?? 0,
    };
  });
}

/** 名札がセルに付いている（上か下に隙間なく接し、左端がそろう。横は画面の端で寄せることがあるので下限だけ見る）。 */
function attached(tip: Box, cell: Box): string | null {
  const below = Math.abs(tip.top - cell.bottom) <= 1.5;
  const above = Math.abs(tip.bottom - cell.top) <= 1.5;
  if (!below && !above) {
    return `縦が接していない（名札 top=${tip.top} bottom=${tip.bottom}／セル top=${cell.top} bottom=${cell.bottom}）`;
  }
  if (!(tip.left <= cell.right && tip.right >= cell.left)) return '横がセルと重ならない';
  // 左端がそろう。セルが画面の左へはみ出しているときは、画面の端（4px）に寄る
  const want = Math.max(4, cell.left);
  if (Math.abs(tip.left - want) > 1.5) {
    return `左端がそろわない（名札 ${tip.left}／セル ${cell.left}）`;
  }
  return null;
}

/** 期限一覧用のデータ：長い名前の期限切れ rows 件と、名前の短い 1 件（省略されない）。 */
async function makeDueData(
  page: Page,
  state: Parameters<typeof makeProject>[1],
  members: Parameters<typeof makeProject>[3],
  rows = 40,
  withShort = false,
) {
  const tag = uniq('Tip');
  const p = await makeProject(
    apiOf(page),
    state,
    `${tag}-とても長いプロジェクト名の試験用データで名札を確かめる`,
    members,
  );
  await sql(
    `INSERT INTO tasks (project_id, name, status_id, sort_key, progress, planned_end_date, created_by, updated_by)
     SELECT $1::uuid, $2 || '-' || lpad(g::text, 3, '0') || '-' || $3,
            (SELECT id FROM statuses WHERE name = '未対応' AND deleted_at IS NULL LIMIT 1),
            'z' || lpad(g::text, 8, '0'), 0,
            (now() AT TIME ZONE 'Asia/Tokyo')::date - (1 + g % 20),
            (SELECT id FROM users WHERE login_id = 'e2e-admin'), (SELECT id FROM users WHERE login_id = 'e2e-admin')
       FROM generate_series(1, $4::int) AS g`,
    [p.id, tag, LONG, rows],
  );
  if (withShort)
    await sql(
      `INSERT INTO tasks (project_id, name, status_id, sort_key, progress, planned_end_date, created_by, updated_by)
     VALUES ($1::uuid, $2, (SELECT id FROM statuses WHERE name = '未対応' AND deleted_at IS NULL LIMIT 1),
             'zz00000000', 0, (now() AT TIME ZONE 'Asia/Tokyo')::date - 30,
             (SELECT id FROM users WHERE login_id = 'e2e-admin'), (SELECT id FROM users WHERE login_id = 'e2e-admin'))`,
      [p.id, SHORT_NAME],
    );
  return p;
}

async function openDashboard(page: Page, projectId: string): Promise<void> {
  await page.goto(`/?project=${projectId}`);
  await expect(
    page.getByRole('heading', { level: 1, name: messages.dashboard.title }),
  ).toBeVisible();
  await expect(page.locator('.dash-due-scroll tbody tr[data-task-id]').first()).toBeVisible();
}

test.describe('[UI-004] 期限一覧の名札（実ブラウザ）', () => {
  test('[UI-004-a] Tab で見える範囲の外の行（15 行目以降）まで進むたびに、全文の名札がセルに付いて出る', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const p = await makeDueData(page, state, ['memberA']);
    await openDashboard(page, p.id);
    const frame = page.locator('.dash-due-scroll');

    // 最初のリンクに焦点を当て、以後は Tab だけで進む
    await frame.locator('tbody tr[data-task-id] a').first().focus();
    let scrolled = 0;
    let maxRow = 0;
    let shotDone = false;
    let prevTop = (await focusInfo(page)).scrollTop;
    const seen: string[] = [];
    for (let i = 0; i < 22; i++) {
      const fi = await focusInfo(page);
      expect(fi.tag, `${i} 回目：焦点が期限一覧のリンクにある`).toBe('A');
      expect(fi.tip, `${i} 回目：セルに全文がある`).toContain(LONG);
      // 名札が、そのセルの全文で出る
      await expect
        .poll(async () => (await tipInfo(page))?.text ?? null, {
          message: `${i} 回目（${fi.rowIndex} 行目）の名札の全文`,
          timeout: 5000,
        })
        .toBe(fi.tip);
      const tip = await tipInfo(page);
      expect(tip?.fits, `${i} 回目：全文が名札に収まる`).toBe(true);
      // 名札の位置：セルに付いている（スクロールの後の位置で測る）
      await expect
        .poll(
          async () => {
            const cur = await focusInfo(page);
            const t = await tipInfo(page);
            return cur.box && t ? attached(t.box, cur.box) : '測れない';
          },
          { message: `${i} 回目（${fi.rowIndex} 行目）の名札の位置`, timeout: 5000 },
        )
        .toBeNull();
      // 名札は 1 つだけ
      expect(await page.locator(TIP).count()).toBe(1);
      if (fi.scrollTop !== prevTop) scrolled++;
      prevTop = fi.scrollTop;
      maxRow = Math.max(maxRow, fi.rowIndex);
      seen.push(`${fi.rowIndex}:${Math.round(fi.scrollTop)}`);
      if (!shotDone && fi.rowIndex >= 16) {
        shotDone = true;
        await shot(page, `a-Tabで${fi.rowIndex}行目まで進んだ`);
      }
      await page.keyboard.press('Tab');
    }
    test
      .info()
      .annotations.push({ type: 'ui004-a', description: `行:枠のscrollTop ${seen.join(' ')}` });
    // 枠が実際にスクロールした（見える範囲の外へ進んだ）こと、15 行目以降まで進んだこと
    expect(scrolled, '枠がスクロールした回数').toBeGreaterThanOrEqual(1);
    expect(maxRow, '到達した行（aria-rowindex。見出しが 1）').toBeGreaterThanOrEqual(16);
    expect((await focusInfo(page)).scrollTop).toBeGreaterThan(0);
  });

  test('[UI-004-a2] 省略されていないセルには出ない／Esc で閉じ、同じセルのまま再表示しない', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const p = await makeDueData(page, state, ['memberA'], 12, true);
    await openDashboard(page, p.id);
    const frame = page.locator('.dash-due-scroll');
    // 名前の短い行（名前のセルは省略されない）：焦点を当てても名札は出ない
    const shortLink = frame.locator('tbody tr[data-task-id] a', { hasText: SHORT_NAME }).first();
    await shortLink.scrollIntoViewIfNeeded();
    await shortLink.focus();
    await page.waitForTimeout(600);
    expect(await tipInfo(page)).toBeNull();
    // 長い名前の行：出る → Esc で消える
    const longLink = frame.locator('tbody tr[data-task-id] a', { hasText: LONG }).first();
    await longLink.focus();
    await expect.poll(async () => (await tipInfo(page))?.text ?? null).toContain(LONG);
    await page.keyboard.press('Escape');
    await expect.poll(async () => await tipInfo(page)).toBeNull();
    // 画面の別の場所へは進まない（Esc は名札だけを閉じる）
    await expect(longLink).toBeFocused();
  });

  test('[UI-004-b] マウスをセルから名札の上へ動かしても残り、名札の外へ出ると消える', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const p = await makeDueData(page, state, ['memberA'], 20);
    await openDashboard(page, p.id);
    const frame = page.locator('.dash-due-scroll');
    const row = frame.locator('tbody tr[data-task-id]', { hasText: LONG }).nth(1);
    const cell = row.locator('td').nth(1);
    const cb = await cell.boundingBox();
    expect(cb).not.toBeNull();
    if (!cb) return;
    // 1. セルの上へ（左端の近く）：名札が出る
    await page.mouse.move(cb.x - 40, cb.y - 60);
    expect(await tipInfo(page)).toBeNull();
    await page.mouse.move(cb.x + 12, cb.y + cb.height / 2, { steps: 6 });
    await expect.poll(async () => (await tipInfo(page))?.text ?? null).toContain(LONG);
    const t0 = await tipInfo(page);
    expect(t0).not.toBeNull();
    if (!t0) return;
    const cellNow = await cell.boundingBox();
    if (cellNow) {
      expect(
        attached(t0.box, {
          left: cellNow.x,
          top: cellNow.y,
          right: cellNow.x + cellNow.width,
          bottom: cellNow.y + cellNow.height,
        }),
      ).toBeNull();
    }
    // 2. 名札の上へ動かす：名札が残る（pointer-events が効く）
    const cx = (t0.box.left + t0.box.right) / 2;
    const cy = (t0.box.top + t0.box.bottom) / 2;
    await page.mouse.move(cx, cy, { steps: 12 });
    await page.waitForTimeout(500);
    const t1 = await tipInfo(page);
    expect(t1?.text, '名札の上にいる間は残る').toContain(LONG);
    await shot(page, 'b-マウスを名札の上に乗せたまま');
    expect(
      await page.evaluate(
        ([x, y]) => document.elementFromPoint(x ?? 0, y ?? 0)?.getAttribute('data-testid') ?? null,
        [cx, cy],
      ),
      '名札がマウスを受ける',
    ).toBe('dash-cell-tip');
    await page.mouse.move(cx + 3, cy + 1, { steps: 3 });
    await page.waitForTimeout(300);
    expect(await tipInfo(page)).not.toBeNull();
    // 3. 名札の外（見出しの上）へ：消える
    const h1 = await page.getByRole('heading', { level: 1 }).boundingBox();
    expect(h1).not.toBeNull();
    if (!h1) return;
    await page.mouse.move(h1.x + 4, h1.y + h1.height / 2, { steps: 10 });
    await expect.poll(async () => await tipInfo(page)).toBeNull();
    // 4. 名札からセルへ戻る：残る（枠の中へ）。さらに枠の外へ出ると消える
    await page.mouse.move(cb.x + 12, cb.y + cb.height / 2, { steps: 6 });
    await expect.poll(async () => (await tipInfo(page))?.text ?? null).toContain(LONG);
    const t2 = await tipInfo(page);
    if (!t2) return;
    await page.mouse.move((t2.box.left + t2.box.right) / 2, (t2.box.top + t2.box.bottom) / 2, {
      steps: 8,
    });
    await page.mouse.move(cb.x + 12, cb.y + cb.height / 2, { steps: 8 });
    await page.waitForTimeout(300);
    expect(await tipInfo(page), '名札からセルへ戻っても残る').not.toBeNull();
    await page.mouse.move(h1.x + 4, h1.y + h1.height / 2, { steps: 10 });
    await expect.poll(async () => await tipInfo(page)).toBeNull();
  });

  test('[UI-004-d] 狭い幅（768px）：横に隠れた列に焦点が来ても、名札がセルに付いて出る', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 768, height: 900 });
    await loginAs(page, 'admin');
    const p = await makeDueData(page, state, ['memberA'], 20);
    await openDashboard(page, p.id);
    const frame = page.locator('.dash-due-scroll');
    const m = await frame.evaluate((el) => ({
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    }));
    expect(m.scrollWidth).toBeGreaterThan(m.clientWidth + 100); // 横にあふれる
    const maxLeft = m.scrollWidth - m.clientWidth;
    // 右端までスクロールして、名前の列を隠す
    await frame.evaluate((el, left) => {
      el.scrollLeft = left;
    }, maxLeft);
    const link = frame.locator('tbody tr[data-task-id] a', { hasText: LONG }).first();
    const hidden = await link.evaluate((el) => {
      const fr = document.querySelector('.dash-due-scroll')!.getBoundingClientRect();
      return el.getBoundingClientRect().left < fr.left;
    });
    expect(hidden, '焦点の前は、名前のリンクが枠の左に隠れている').toBe(true);
    // キーボード（Tab）で焦点を入れる：枠の手前の要素から Tab
    await page.locator('.dash-due-scroll').evaluate((el) => {
      const prev = el.closest('section')?.querySelector<HTMLElement>('h2, h1');
      prev?.setAttribute('tabindex', '-1');
      prev?.focus();
    });
    await page.keyboard.press('Tab');
    const fi = await focusInfo(page);
    expect(fi.tag).toBe('A');
    test.info().annotations.push({
      type: 'ui004-d',
      description: `焦点後の scrollLeft=${fi.scrollLeft}／最大 ${maxLeft}／セルの左 ${fi.box?.left}`,
    });
    expect(fi.box?.left ?? 0, '準備：名前のセルが画面の左へはみ出している').toBeLessThan(0);
    await expect.poll(async () => (await tipInfo(page))?.text ?? null).toBe(fi.tip);
    await expect
      .poll(async () => {
        const cur = await focusInfo(page);
        const t = await tipInfo(page);
        return cur.box && t ? attached(t.box, cur.box) : '測れない';
      })
      .toBeNull();
    // 以後の Tab（縦にスクロールしながら）でも付いている
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      const c = await focusInfo(page);
      await expect.poll(async () => (await tipInfo(page))?.text ?? null).toBe(c.tip);
      await expect
        .poll(async () => {
          const cur = await focusInfo(page);
          const t = await tipInfo(page);
          return cur.box && t ? attached(t.box, cur.box) : '測れない';
        })
        .toBeNull();
    }
    // ページ全体は横にあふれない
    const doc = await page.evaluate(() => ({
      s: document.documentElement.scrollWidth,
      c: document.documentElement.clientWidth,
    }));
    expect(doc.s).toBeLessThanOrEqual(doc.c);
  });

  test('[UI-004-e] 画面の下の端：名札が入りきらないときは上に出る（ページのスクロールにも付いてくる）', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 520 });
    await loginAs(page, 'admin');
    const p = await makeDueData(page, state, ['memberA'], 30);
    await openDashboard(page, p.id);
    const frame = page.locator('.dash-due-scroll');
    const link = frame.locator('tbody tr[data-task-id] a', { hasText: LONG }).nth(6);
    // 枠の中でセルが見えていて、ページのスクロールでセルが画面の下の端（下 10px）に来るようにする
    await link.scrollIntoViewIfNeeded();
    const need = await link.evaluate((el) => {
      const td = el.closest('td')!.getBoundingClientRect();
      return td.bottom - (window.innerHeight - 10);
    });
    await page.evaluate((dy) => window.scrollBy(0, dy), need);
    const gap = await link.evaluate(
      (el) => window.innerHeight - el.closest('td')!.getBoundingClientRect().bottom,
    );
    test.info().annotations.push({
      type: 'ui004-e-gap',
      description: `セル下端と画面の下の差 ${gap}px（need=${need}）`,
    });
    expect(gap, '準備：セルの下に名札の入る余地がない').toBeLessThan(30);
    expect(gap).toBeGreaterThanOrEqual(0);
    await link.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    await expect.poll(async () => (await tipInfo(page))?.text ?? null).toContain(LONG);
    const fi = await focusInfo(page);
    const t = await tipInfo(page);
    expect(t && fi.box ? attached(t.box, fi.box) : '測れない').toBeNull();
    // 上に出ている（名札の下端がセルの上端）。画面の外へはみ出さない
    expect(Math.abs((t?.box.bottom ?? 0) - (fi.box?.top ?? 0))).toBeLessThanOrEqual(1.5);
    expect(t?.box.top ?? -1).toBeGreaterThanOrEqual(0);
    expect(t?.box.bottom ?? 9999).toBeLessThanOrEqual(520);
    // ページを上へ戻すと、セルが画面の下に余裕を持つので、下に出る（位置が測り直される）
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect
      .poll(async () => {
        const cur = await focusInfo(page);
        const tt = await tipInfo(page);
        if (!cur.box || !tt) return '測れない';
        return attached(tt.box, cur.box);
      })
      .toBeNull();
  });

  test('[UI-004-f] 名札が出たまま、ダイアログ（ログイン期限の予告）が開いたら、名札が消える', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const p = await makeDueData(page, state, ['memberB'], 20);
    // 期限の予告は担当者（memberB）のセッションで起こす（TC-223 と同じ方法）。管理者のセッションは触らない
    await page.context().clearCookies();
    await installBrowserClock(page);
    await loginAs(page, 'memberB', { reuse: false });
    await openDashboard(page, p.id);
    const frame = page.locator('.dash-due-scroll');
    // マウスをセルに置いたまま（焦点は動かさない）名札を出す
    const cell = frame
      .locator('tbody tr[data-task-id]', { hasText: LONG })
      .first()
      .locator('td')
      .nth(1);
    const cb = await cell.boundingBox();
    expect(cb).not.toBeNull();
    if (!cb) return;
    await page.mouse.move(cb.x + 12, cb.y + cb.height / 2, { steps: 4 });
    await expect.poll(async () => (await tipInfo(page))?.text ?? null).toContain(LONG);
    // 56 分たつ → 予告のダイアログ
    expect(await ageSessions(56 * 60_000, state.accounts.memberB.loginId)).toBeGreaterThan(0);
    await advanceBrowserClock(page, 56 * 60_000);
    const dialog = page.getByRole('alertdialog', { name: messages.auth.expiry.idleTitle });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    // マウスはセルの上のまま。名札は消えている
    await expect.poll(async () => await tipInfo(page)).toBeNull();
    // マウスを少し動かしても、ダイアログが開いている間は出ない
    await page.mouse.move(cb.x + 20, cb.y + cb.height / 2, { steps: 3 });
    await page.waitForTimeout(400);
    expect(await tipInfo(page)).toBeNull();
    await expect(dialog).toBeVisible();
  });
});
