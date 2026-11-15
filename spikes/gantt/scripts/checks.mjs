// 機能確認（実ブラウザ）：node scripts/checks.mjs
import { chromium } from 'playwright-core';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://localhost:5198/?';
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const res = {};
const day = (d) => (d ? `${d.getMonth() + 1}/${d.getDate()}` : null);

async function open(qs, opt = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, ...opt });
  const page = await ctx.newPage();
  const reqs = [];
  page.on('request', (r) => reqs.push(r.url()));
  page.on('dialog', (d) => {
    res.dialog = d.message();
    d.dismiss();
  });
  await page.goto(BASE + qs);
  await page.waitForFunction(() => window.__ready);
  await page.waitForTimeout(500);
  return { page, ctx, reqs };
}

// 1) XSS（SEC-018）
{
  const { page, ctx, reqs } = await open('n=12&xss=1');
  await page.evaluate(() => {
    document.querySelector('.wx-chart').scrollLeft = 0;
  });
  // 1・2番のタスクは左の表と棒の両方に出る。全部の行を出すため完了を隠さず、描画された範囲で探す
  await page.waitForTimeout(300);
  const probe = await page.evaluate(async () => {
    const out = { xss: window.__xss ?? null };
    // 全タスクを順に画面へ出して、危険な名前の行の DOM を調べる
    const g = document.querySelector('.wx-table-container, .wx-grid, .wx-chart');
    const scroller = [...document.querySelectorAll('*')].find(
      (e) => e.scrollHeight > e.clientHeight + 500 && getComputedStyle(e).overflowY !== 'visible',
    );
    if (scroller) {
      for (let y = 0; y < scroller.scrollHeight; y += 400) {
        scroller.scrollTop = y;
        await new Promise((r) => setTimeout(r, 30));
      }
    }
    out.imgInGantt = document.querySelectorAll(
      '#gantt-host img, #gantt-host svg[onload], #gantt-host script',
    ).length;
    out.textHit =
      document.querySelector('#gantt-host')?.textContent.includes('<img src=x onerror=') ?? false;
    out.xssAfter = window.__xss ?? null;
    return out;
  });
  res.xss = {
    ...probe,
    dialog: res.dialog ?? null,
    externalRequests: reqs.filter((u) => !u.startsWith('http://localhost')),
  };
  await ctx.close();
}

// 2) 閲覧のみ：ドラッグしても日付が動かない／つまみ無し
{
  const { page, ctx } = await open('n=300&ro=1');
  await page.evaluate(() => {
    document.querySelector('.wx-chart').scrollLeft = 1300;
  });
  await page.waitForTimeout(400);
  const t = await page.evaluate(() => {
    const c = document.querySelector('.wx-chart').getBoundingClientRect();
    const b = [...document.querySelectorAll('.wx-bar')].find(
      (b) =>
        /wx-task/.test(b.className) &&
        !/(overdue|soon|done|\bsu)/.test(b.className.replace('wx-task', '')) &&
        b.getBoundingClientRect().left > c.left + 20 &&
        b.getBoundingClientRect().right < c.right - 20 &&
        b.getBoundingClientRect().width > 100 &&
        b.getBoundingClientRect().top > c.top + 40,
    );
    const r = b.getBoundingClientRect();
    return {
      id: +b.getAttribute('data-id'),
      x: r.left,
      y: r.top + r.height / 2,
      w: r.width,
      resizeEls: b.querySelectorAll('[class*=resize]').length,
      cursor: getComputedStyle(b).cursor,
    };
  });
  const before = await page.evaluate((id) => window.__api.getTask(id).start.getTime(), t.id);
  await page.mouse.move(t.x + t.w / 2, t.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(t.x + t.w / 2 + 10 * i, t.y);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const after = await page.evaluate((id) => window.__api.getTask(id).start.getTime(), t.id);
  res.readonly = { moved: before !== after, cursor: t.cursor, resizeEls: t.resizeEls };
  await ctx.close();
}

// 3) キーボード編集（補った実装）
{
  const { page, ctx } = await open('n=300');
  await page.evaluate(() => {
    document.querySelector('.wx-chart').scrollLeft = 1300;
  });
  await page.waitForTimeout(400);
  const t = await page.evaluate(() => {
    const c = document.querySelector('.wx-chart').getBoundingClientRect();
    const b = [...document.querySelectorAll('.wx-bar')].find(
      (b) =>
        /wx-task/.test(b.className) &&
        !/(overdue|soon|done|\bsu)/.test(b.className.replace('wx-task', '')) &&
        b.getBoundingClientRect().left > c.left + 20 &&
        b.getBoundingClientRect().right < c.right - 20 &&
        b.getBoundingClientRect().top > c.top + 40,
    );
    return {
      id: +b.getAttribute('data-id'),
      tab: b.getAttribute('tabindex'),
      role: b.getAttribute('role'),
      label: b.getAttribute('aria-label'),
    };
  });
  res.a11yAttrs = t;
  const get = () =>
    page.evaluate((id) => {
      const k = window.__api.getTask(id);
      return `${k.start.getMonth() + 1}/${k.start.getDate()}〜${k.end.getMonth() + 1}/${k.end.getDate()}(排他)`;
    }, t.id);
  res.kbd = { before: await get() };
  await page.locator(`.wx-bar[data-id='${t.id}']`).focus();
  res.kbd.focused = await page.evaluate(() => document.activeElement?.getAttribute('data-id'));
  await page.keyboard.press('Space');
  res.kbd.enterEditNotice = await page.locator('#notice').textContent();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  res.kbd.afterMove2 = await get();
  await page.keyboard.press('Shift+ArrowRight');
  res.kbd.afterEnd1 = await get();
  await page.keyboard.press('Control+ArrowLeft');
  res.kbd.afterStartMinus1 = await get();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  res.kbd.afterEnter = await get();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  res.kbd.afterEsc = await get();
  // Tab 到達性：最初の Tab で棒に到達するか
  await ctx.close();
}

// 4) 409 → 戻る（キーボード経由でも）
{
  const { page, ctx } = await open('n=300&conflict=1');
  await page.evaluate(() => {
    document.querySelector('.wx-chart').scrollLeft = 1300;
  });
  await page.waitForTimeout(400);
  const id = await page.evaluate(() => {
    const c = document.querySelector('.wx-chart').getBoundingClientRect();
    const b = [...document.querySelectorAll('.wx-bar')].find(
      (b) =>
        /wx-task/.test(b.className) &&
        !/(overdue|soon|done|\bsu)/.test(b.className.replace('wx-task', '')) &&
        b.getBoundingClientRect().left > c.left + 20 &&
        b.getBoundingClientRect().right < c.right - 20 &&
        b.getBoundingClientRect().top > c.top + 40,
    );
    return +b.getAttribute('data-id');
  });
  const get = () =>
    page.evaluate((id) => {
      const k = window.__api.getTask(id);
      return `${k.start.getMonth() + 1}/${k.start.getDate()}〜${k.end.getMonth() + 1}/${k.end.getDate()}`;
    }, id);
  const before = await get();
  await page.locator(`.wx-bar[data-id='${id}']`).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  res.conflictKbd = {
    before,
    after: await get(),
    notice: await page.locator('#notice').textContent(),
  };
  await ctx.close();
}

// 5) 開始日未設定の菱形・期限切れ・期限間近・完了の見た目
{
  const { page, ctx } = await open('n=300');
  await page.evaluate(() => {
    document.querySelector('.wx-chart').scrollLeft = 300;
  });
  await page.waitForTimeout(400);
  res.classes = await page.evaluate(() => {
    const out = {};
    for (const b of document.querySelectorAll('.wx-bar')) {
      const k = b.className.replace(/wx-[A-Za-z0-9]{8} /g, '').replace('wx-bar ', '');
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  });
  await ctx.close();
}

// 6) スマートフォン（375px・タッチ）：閲覧のみ、タップで要約
{
  const { page, ctx } = await open('n=300&phone=1&scale=week', {
    viewport: { width: 375, height: 700 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  await page.evaluate(() => {
    const s = window.__api.getState();
    document.querySelector('.wx-chart').scrollLeft = Math.max(
      0,
      ((new Date(2026, 10, 15) - s._start) / 86400000) * s._scales.lengthUnitWidth - 150,
    );
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'shots/phone-week.png' });
  const info = await page.evaluate(() => ({
    panels: window.__api.getState()._displayPanels,
    compact: window.__api.getState()._compactMode,
    docW: document.documentElement.scrollWidth,
    todayLine: !!document.querySelector('[data-testid=today-line]'),
  }));
  // タップ
  const bar = await page.evaluate(() => {
    const c = document.querySelector('.wx-chart').getBoundingClientRect();
    const b = [...document.querySelectorAll('.wx-bar')].find(
      (b) =>
        /wx-task/.test(b.className) &&
        !/summary/.test(b.className) &&
        b.getBoundingClientRect().left > c.left &&
        b.getBoundingClientRect().right < c.right &&
        b.getBoundingClientRect().top > c.top + 30,
    );
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (bar) {
    await page.touchscreen.tap(bar.x, bar.y);
    await page.waitForTimeout(400);
  }
  info.sheet = await page.locator('#sheet').count();
  info.tapped = !!bar;
  res.phone = info;
  await page.screenshot({ path: 'shots/phone-tap.png' });
  await ctx.close();
}

console.log(JSON.stringify(res, null, 1));
await browser.close();
process.exit(0);
