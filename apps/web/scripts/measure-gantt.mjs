// SCR-08 ガント部品の性能の計測（ADR-008 の条件：300件の表示完了 p95 が 2 秒以内。NFR-001）。
// 実ブラウザ（Chrome）・本番ビルドで、製品の GanttView（apps/web/src/features/gantt）を 300 件で描く。
// 試作の計測（spikes/gantt/scripts/measure.mjs）と同じ測り方：マウント開始 → 最初の棒が出て、さらに2フレーム後。
//
// 使い方（apps/web で）：
//   pnpm perf:gantt                     … 本番ビルド → 300件・20回・通常の速度・日単位
//   node scripts/measure-gantt.mjs 300 20 4 week   … 件数 回数 CPU抑制倍率 単位（ビルド済みの .perf-dist/gantt を使う）
// 環境変数：CHROME_PATH（Chrome の場所。既定は OS ごとの標準の場所）。
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
// playwright-core はルートの devDependencies（製品の依存ではない）。見つからなければ分かる文で止める（SEC-091）
let chromium;
try {
  ({ chromium } = createRequire(path.join(root, 'package.json'))('playwright-core'));
} catch {
  console.error(
    'playwright-core が見つかりません。作業フォルダのルートで pnpm install を実行してください（ルートの devDependencies にあります）。',
  );
  process.exit(1);
}

const [N = '300', RUNS = '20', THROTTLE = '1', SCALE = 'day'] = process.argv.slice(2);
const CHROME =
  process.env.CHROME_PATH ??
  (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/usr/bin/google-chrome');
const pct = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const r1 = (x) => Math.round(x * 10) / 10;
const stat = (a) => ({ p50: r1(pct(a, 50)), p95: r1(pct(a, 95)), max: r1(Math.max(...a)) });

const server = await preview({
  configFile: path.join(root, 'vite.perf.config.ts'),
  root: path.join(root, 'perf'),
  preview: { port: 5198, strictPort: true, host: '127.0.0.1' },
});
const base = `http://127.0.0.1:5198/gantt.html`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const chromeVersion = browser.version();
const ready = [];
const domBars = [];
const scrollV = [];
const scrollH = [];
const scaleSwitch = [];
const longTasks = [];
try {
  for (let i = 0; i < Number(RUNS); i++) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    if (Number(THROTTLE) > 1) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(THROTTLE) });
    }
    await page.addInitScript(() => {
      window.__long = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) window.__long += e.duration > 50 ? 1 : 0;
      }).observe({ entryTypes: ['longtask'] });
    });
    await page.goto(`${base}?n=${N}&scale=${SCALE}`);
    await page.waitForFunction(() => window.__ready, null, { timeout: 120000 });
    ready.push(await page.evaluate(() => window.__ready));
    domBars.push(await page.evaluate(() => document.querySelectorAll('.wx-bar').length));
    await page.waitForTimeout(300);
    // 縦・横スクロール：40 ステップ。各ステップの「実行 → 2 フレーム後」までの時間
    for (const [axis, out, step] of [
      ['top', scrollV, 180],
      ['left', scrollH, 120],
    ]) {
      const v = await page.evaluate(
        async ([ax, st]) => {
          const api = window.__api;
          const res = [];
          for (let k = 1; k <= 40; k++) {
            const t0 = performance.now();
            api.exec('scroll-chart', { [ax]: k * st });
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            res.push(performance.now() - t0);
          }
          return res;
        },
        [axis, step],
      );
      out.push(...v);
    }
    // 表示単位の切り替え（日 → 週）
    scaleSwitch.push(
      await page.evaluate(async () => {
        const t0 = performance.now();
        document.querySelectorAll('input[name=scale]')[1].click();
        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return performance.now() - t0;
      }),
    );
    longTasks.push(await page.evaluate(() => window.__long));
    await ctx.close();
  }
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
const result = {
  versions: { chrome: chromeVersion, node: process.version },
  n: Number(N),
  runs: Number(RUNS),
  cpuThrottle: Number(THROTTLE),
  scale: SCALE,
  timeToRenderMs: stat(ready),
  gate: { limitMs: 2000, p95Ms: r1(pct(ready, 95)), pass: pct(ready, 95) <= 2000 },
  domBarsAfterMount: { min: Math.min(...domBars), max: Math.max(...domBars) },
  verticalScrollStepMs: stat(scrollV),
  horizontalScrollStepMs: stat(scrollH),
  scaleSwitchMs: stat(scaleSwitch),
  longTasksPerRun: r1(longTasks.reduce((a, b) => a + b, 0) / longTasks.length),
};
console.log(JSON.stringify(result));
process.exit(0);
