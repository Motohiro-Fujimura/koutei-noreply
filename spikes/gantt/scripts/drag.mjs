// ドラッグ操作の確認（実ブラウザ）。使い方：node scripts/drag.mjs "n=300&scale=week" [scrollLeft] [minWidth]
import { chromium } from 'playwright-core';
const qs = process.argv[2] ?? 'n=300';
const SL = Number(process.argv[3] ?? 1300);
const MINW = Number(process.argv[4] ?? 100);
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
await page.goto(`http://localhost:5198/?${qs}`);
await page.waitForFunction(() => window.__ready);
await page.evaluate((sl) => {
  document.querySelector('.wx-chart').scrollLeft = sl;
}, SL);
await page.waitForTimeout(500);
// 第5引数 = 倍率。月単位は1日が3.4pxしかないため、倍率10で「約22日」相当を動かして日付への吸着を見る
const dw =
  (await page.evaluate(() => window.__api.getState()._scales.lengthUnitWidth)) *
  Number(process.argv[5] ?? 1);
console.log('1日の幅(px)', dw);
const day = (iso) =>
  iso
    ? new Date(iso).toLocaleDateString('ja-JP', {
        timeZone: 'Asia/Tokyo',
        month: 'numeric',
        day: 'numeric',
      })
    : null;
const task = (id) =>
  page.evaluate((id) => {
    const t = window.__api.getTask(id);
    return { s: t.start?.toISOString?.(), e: t.end?.toISOString?.() };
  }, id);
const show = async (label, id) => {
  const t = await task(id);
  console.log(
    label.padEnd(34),
    day(t.s),
    '→',
    day(t.e),
    '(終了は排他)',
    '| notice:',
    JSON.stringify(await page.locator('#notice').textContent()),
  );
};
const rectOf = (id) =>
  page.evaluate((id) => {
    const r = document.querySelector(`.wx-bar[data-id='${id}']`).getBoundingClientRect();
    return { x: r.left, y: r.top + r.height / 2, w: r.width };
  }, id);
async function pick() {
  return page.evaluate((minW) => {
    const bars = [...document.querySelectorAll('.wx-bar')].filter(
      (b) =>
        /wx-task/.test(b.className) &&
        !/(overdue|soon|done|\bsu)/.test(b.className.replace('wx-task', '')),
    );
    const c = document.querySelector('.wx-chart').getBoundingClientRect();
    const b = bars.find((b) => {
      const r = b.getBoundingClientRect();
      return (
        r.left > c.left + 20 &&
        r.right < c.right - 20 &&
        r.width > minW &&
        r.top > c.top + 40 &&
        r.bottom < c.bottom - 5
      );
    });
    return b ? +b.getAttribute('data-id') : null;
  }, MINW);
}
async function dragBy(x, y, dx, steps = 8) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(x + (dx * i) / steps, y);
  await page.mouse.up();
  await page.waitForTimeout(350);
}
const id = await pick();
console.log('target', id);
await show('before', id);
let r = await rectOf(id);
await dragBy(r.x + r.w / 2, r.y, dw * 2.2); // 全体を2.2日分右へ
await show('move +2.2d', id);
r = await rectOf(id);
await dragBy(r.x + r.w - 3, r.y, dw * 2);
await show('right edge +2d', id);
r = await rectOf(id);
await dragBy(r.x + 3, r.y, dw * 1);
await show('left edge +1d', id);
r = await rectOf(id);
await dragBy(r.x + r.w - 3, r.y, -(r.w + 100), 12);
await show('right edge before start', id);
await page.screenshot({ path: 'shots/after-drag.png' });
await browser.close();
