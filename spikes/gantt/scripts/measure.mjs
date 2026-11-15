// 性能の計測（実ブラウザ・本番ビルド）。
// 使い方：node scripts/measure.mjs <件数> <回数> <CPU抑制倍率> [scale]
//   例：node scripts/measure.mjs 300 20 1      → 300件・20回・通常速度
//       node scripts/measure.mjs 300 20 4      → CPU を 1/4 に抑えて計測（低性能 PC・スマホの目安）
// 前提：別の端末で `pnpm build && pnpm exec vite preview` を起動しておく（http://localhost:5198）。
import { chromium } from 'playwright-core';

const [N = '300', RUNS = '10', THROTTLE = '1', SCALE = 'day'] = process.argv.slice(2);
const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const pct = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const r1 = (x) => Math.round(x * 10) / 10;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ready = [],
  domBars = [],
  scrollV = [],
  scrollH = [],
  scaleSwitch = [],
  longTasks = [];
for (let i = 0; i < Number(RUNS); i++) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (Number(THROTTLE) > 1)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(THROTTLE) });
  await page.addInitScript(() => {
    window.__long = 0;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) window.__long += e.duration > 50 ? 1 : 0;
    }).observe({ entryTypes: ['longtask'] });
  });
  await page.goto(`http://localhost:5198/?n=${N}&scale=${SCALE}`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 120000 });
  ready.push(await page.evaluate(() => window.__ready));
  domBars.push(await page.evaluate(() => document.querySelectorAll('.wx-bar').length));
  await page.waitForTimeout(300);
  // 縦スクロール：5行ずつ40ステップ。各ステップの「実行→2フレーム後」までの時間
  const v = await page.evaluate(async () => {
    const api = window.__api;
    const out = [];
    for (let k = 1; k <= 40; k++) {
      const t0 = performance.now();
      api.exec('scroll-chart', { top: k * 180 });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      out.push(performance.now() - t0);
    }
    return out;
  });
  scrollV.push(...v);
  const h = await page.evaluate(async () => {
    const api = window.__api;
    const out = [];
    for (let k = 1; k <= 40; k++) {
      const t0 = performance.now();
      api.exec('scroll-chart', { left: k * 120 });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      out.push(performance.now() - t0);
    }
    return out;
  });
  scrollH.push(...h);
  // 表示単位の切り替え（日→週）
  const sw = await page.evaluate(async () => {
    const t0 = performance.now();
    document.querySelectorAll('input[name=scale]')[1].click();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - t0;
  });
  scaleSwitch.push(sw);
  longTasks.push(await page.evaluate(() => window.__long));
  await ctx.close();
}
await browser.close();
const stat = (a) => ({ p50: r1(pct(a, 50)), p95: r1(pct(a, 95)), max: r1(Math.max(...a)) });
console.log(
  JSON.stringify({
    n: Number(N),
    runs: Number(RUNS),
    cpuThrottle: Number(THROTTLE),
    scale: SCALE,
    mountToFirstPaintMs: stat(ready),
    domBarsAfterMount: { min: Math.min(...domBars), max: Math.max(...domBars) },
    verticalScrollStepMs: stat(scrollV),
    horizontalScrollStepMs: stat(scrollH),
    scaleSwitchMs: stat(scaleSwitch),
    longTasksPerRun: r1(longTasks.reduce((a, b) => a + b, 0) / longTasks.length),
  }),
);
process.exit(0);
