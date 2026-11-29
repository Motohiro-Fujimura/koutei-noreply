/**
 * 表示完了の計測（ブラウザの描画を含む。NFR-001・TC-301。テスト計画書 4.4.2・4.4.5）。
 *
 *   # 1) 別のウィンドウで、20 名の背景負荷（4.4.1）を流す（--duration-s は、この計測が終わるまでの長さ。目安 2,400 秒）
 *   pnpm perf:load --scenario=background --profile=standard --duration-s=2400 --label=bg
 *   # 2) すぐに、この計測を始める（背景の定常状態〔約 92 秒後〕を待って測り始める）
 *   pnpm --filter @app/api exec tsx ../../tests/perf/render.ts --start-after-s=95
 *
 * 2 つの測り方（--mode。既定 all＝両方）：
 *   nav  （合否に使う。NFR-001）：ログイン後の画面の中の移動。①API でログイン ②新しいタブで中立の画面 SCR-10（/projects）を開き、
 *         内容が出そろい、始まった /api/v1 の要求がすべて終わり、さらに 1 秒間何も起きないのを待つ（計測に入れない）
 *         ③ history.pushState ＋ popstate（React Router の画面の中の移動）を起こした時点を始点にする。新しいページの読み込みが
 *         起きていないことを毎回確かめ（ページの目印が残っていること）、起きていればその回は誤りとする。
 *         終点：内容が出そろい（下の判定）、2 回の requestAnimationFrame で描画が確定し、始点の後に始まった /api/v1 の要求の応答の受信がすべて終わった時点。
 *         1 回ごとにタブを閉じて新しいタブにする（目的の画面のデータが画面のキャッシュに無い状態を毎回測る）。各画面 100 回（順は乱数）。
 *         **時間内（--timeout-ms。既定 30 秒）に出そろわなかった回・誤りの回は除かず、2,001 ms 以上（実際の値の大きいほう）として p95 に入れる。**
 *   cold （参考。合否に使わない）：新しいタブで目的の URL を開いてから終点まで（アプリの起動を含む。v0.3 までの測り方）。各画面 30 回。
 *
 * 「出そろった」の判定（画面の DOM。文言には依存しない。設計 v0.19 の印）：
 *   list      ：表（task-table）の最初の行が見える
 *   kanban    ：全列の section.kanban-col[data-card-count] の値の和が期待の枚数（プロジェクトのタスク件数。--kanban-count で変更）に一致し、
 *               カードのある各列で最初のカード（li[data-card-id]）が DOM にある。列は 31 枚以上で見える範囲だけ描くので、カードの総数は数えない
 *   gantt     ：棒（.bar-inner）が 10 本以上（ガントは行を仮想化。--gantt-min で変更）
 *   dashboard ：本体（.dash-main）があり、期限一覧の表があるときは最初の行（tbody tr[data-task-id]）がある。期限一覧は仮想化されるので行数は数えず、
 *               表の aria-rowcount（−1＝期限一覧の件数）を記録に残す
 *
 * オプション：--base-url（画面と API を同じ origin で配信しているもの。既定 http://127.0.0.1:3200。pnpm perf:serve を
 *   WEB_DIST_DIR=<画面の dist> 付きで起動）／--mode=nav|cold|all／--iterations（nav の各画面の回数。既定 100）／--cold-iterations（既定 30）／
 *   --think-ms（1 回ごとの待ち。既定 500）／--start-after-s（測り始めを遅らせる。背景の暖機を待つ。既定 0）／--timeout-ms／
 *   --dashboard-user=<ログイン ID>（既定は、期限切れ＋期限間近が最も多い担当者を API で探す）／--label／--allow-remote=<ホスト名>
 * 計測者は 1 名（Chrome の最新版。画面 1280×1000）。計測の PC の CPU・メモリと Chrome の版を結果に記録する。背景の 20 名を足して計 21 名。
 * 安全：load.ts と同じ。既定は 127.0.0.1／localhost だけ。ポート 3000・3100・5173・5273 は拒否。本番には使わない。
 * 結果は tests/perf/.output/ に JSON で残す。nav の判定が NG なら終了コード 1。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { resolve } from 'node:path';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Request,
} from 'playwright-core';
import {
  assertSafeTarget,
  perfFetch,
  OUTPUT_DIR,
  PERF_API_PORT,
  createRng,
  loadPerfState,
  summarize,
  type PerfState,
} from './support.js';

const args = process.argv.slice(2);
const argOf = (name: string): string | undefined =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const baseUrl = (argOf('base-url') ?? `http://127.0.0.1:${PERF_API_PORT}`).replace(/\/$/, '');
const MODE = argOf('mode') ?? 'all';
if (!['nav', 'cold', 'all'].includes(MODE))
  throw new Error('--mode は nav・cold・all のどれかです');
const NAV_ITERATIONS = Number(argOf('iterations') ?? 100);
const COLD_ITERATIONS = Number(argOf('cold-iterations') ?? 30);
const THINK_MS = Number(argOf('think-ms') ?? 500);
const TIMEOUT_MS = Number(argOf('timeout-ms') ?? 30_000);
const START_AFTER_S = Number(argOf('start-after-s') ?? 0);
const LABEL = argOf('label') ?? 'render';
if (!/^[A-Za-z0-9_-]{1,40}$/.test(LABEL)) {
  throw new Error('--label は英数字・_・- の 1〜40 文字にしてください');
}

// ---- 送信先の安全弁（support.ts の assertSafeTarget。load.ts と共通。SECG-004） ----
const target = new URL(baseUrl);
assertSafeTarget(target, argOf('allow-remote'));
const ORIGIN = target.origin;

const TARGET_P95_MS = 2000; // NFR-001
/** 画面が出した、送信先以外の origin への要求（あれば異常。X-Forwarded-For が付いてしまうため）。 */
const offOrigin = new Set<string>();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---- ブラウザ側で動く関数が使う、最小の型（DOM の型は tsconfig に入れていない） ----
interface El {
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
  getBoundingClientRect(): { width: number; height: number };
}
declare const document: {
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
};
declare const window: { __perfPage?: number; dispatchEvent(e: unknown): boolean };
declare const history: { pushState(data: unknown, unused: string, url: string): void };
declare const PopStateEvent: new (type: string) => unknown;
declare const requestAnimationFrame: (cb: () => void) => number;

/** 2 回の requestAnimationFrame（描画の確定）。 */
const nextPaint = (): Promise<void> =>
  new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

/** 目印を付ける（ページが読み込み直されると消える）。 */
const markPage = (): number => {
  window.__perfPage = 1;
  return performance.timeOrigin;
};

/** pushState ＋ popstate（React Router の画面の中の移動）。ページの目印が残っていれば true。 */
const spaNavigate = (url: string): boolean => {
  if (window.__perfPage !== 1) return false;
  history.pushState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
  return true;
};

const stillSamePage = (): boolean => window.__perfPage === 1;

// ---- 画面の定義 ----
type ScreenName = 'list' | 'kanban' | 'gantt' | 'dashboard';
interface Screen {
  name: ScreenName;
  /** 移動先（origin からの相対）。 */
  path(state: PerfState): string;
  /** 出そろったか（1 回の確認。DOM だけを見る）。 */
  isReady(page: Page, state: PerfState): Promise<boolean>;
}

const kanbanProbe = (expected: number): boolean => {
  const cols = Array.from(document.querySelectorAll('section.kanban-col[data-card-count]'));
  let sum = 0;
  for (const c of cols) {
    const n = Number(c.getAttribute('data-card-count'));
    sum += n;
    if (n > 0) {
      const first = c.querySelector('li[data-card-id]');
      if (first === null || first.getBoundingClientRect().height === 0) return false;
    }
  }
  return cols.length > 0 && sum === expected;
};

const dashboardProbe = (): boolean => {
  if (document.querySelector('.dash-main') === null) return false;
  const table = document.querySelector('.dash-due-scroll table');
  if (table === null) return true;
  return document.querySelector('.dash-due-scroll tbody tr[data-task-id]') !== null;
};

const SCREENS: Screen[] = [
  {
    name: 'list',
    path: (s) => `/tasks?project=${s.projects.list.id}`,
    isReady: async (page) =>
      (await page.locator('table.task-table tbody tr').first().isVisible()) === true,
  },
  {
    name: 'kanban',
    path: (s) => `/kanban?project=${s.projects.kanban.id}`,
    isReady: (page, s) =>
      page.evaluate(kanbanProbe, Number(argOf('kanban-count') ?? s.projects.kanban.tasks)),
  },
  {
    name: 'gantt',
    path: (s) => `/gantt?project=${s.projects.gantt.id}`,
    isReady: async (page) =>
      (await page.locator('.bar-inner').count()) >= Number(argOf('gantt-min') ?? 10),
  },
  {
    name: 'dashboard',
    path: () => '/',
    isReady: (page) => page.evaluate(dashboardProbe),
  },
];

async function waitUntilReady(page: Page, screen: Screen, state: PerfState): Promise<void> {
  const t0 = performance.now();
  for (;;) {
    if (await screen.isReady(page, state)) return;
    if (performance.now() - t0 > TIMEOUT_MS) {
      throw new Error(`${screen.name}：${TIMEOUT_MS} ms 以内に出そろいませんでした`);
    }
    await sleep(20);
  }
}

/** 始点の後に始まった /api/v1 の要求の完了を追う。 */
function trackApi(page: Page): { done(): Promise<void>; stop(): void } {
  const pending: Promise<unknown>[] = [];
  const on = (r: Request): void => {
    if (!r.url().includes('/api/v1/')) return;
    pending.push(
      r
        .response()
        .then((res) => res?.finished())
        .catch(() => undefined),
    );
  };
  page.on('request', on);
  return {
    done: async () => {
      // 終点の確認の間にも新しい要求が始まりうるので、増えなくなるまで待つ。応答が返らない要求があっても、
      // TIMEOUT_MS を超えたらその回は誤り（2,001 ms 以上として p95 に入る。RVG-007）
      const settle = async (): Promise<void> => {
        let n = -1;
        while (n !== pending.length) {
          n = pending.length;
          await Promise.all(pending);
        }
      };
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          settle(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`/api/v1 の要求が ${TIMEOUT_MS} ms 以内に終わりませんでした`)),
              TIMEOUT_MS,
            );
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    stop: () => page.off('request', on),
  };
}

/** SCR-10 を開き、内容が出そろい、要求がすべて終わり、1 秒間何も起きない状態にする（計測に入れない）。 */
async function settleOnProjects(page: Page): Promise<void> {
  let lastActivity = performance.now();
  let inflight = 0;
  const bump = (): void => {
    lastActivity = performance.now();
  };
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/')) {
      inflight++;
      bump();
    }
  });
  const fin = (r: Request): void => {
    if (r.url().includes('/api/v1/')) {
      inflight = Math.max(0, inflight - 1);
      bump();
    }
  };
  page.on('requestfinished', fin);
  page.on('requestfailed', fin);
  await page.goto('/projects', { waitUntil: 'commit' });
  await page
    .getByRole('heading', { level: 1 })
    .first()
    .waitFor({ state: 'visible', timeout: TIMEOUT_MS });
  const t0 = performance.now();
  while (inflight > 0 || performance.now() - lastActivity < 1000) {
    if (performance.now() - t0 > TIMEOUT_MS) throw new Error('SCR-10 が落ち着きませんでした');
    await sleep(50);
  }
}

// ---- 記録 ----
interface Series {
  /** 成功した回の所要時間。 */
  ok: number[];
  /** p95 に使う値：成功は所要時間、失敗・時間切れは除かずに 2,001 ms 以上（実際の値の大きいほう）。 */
  all: number[];
  errors: number;
  reasons: Record<string, number>;
  /** ダッシュボードの期限一覧の件数（aria-rowcount − 1）の記録など。 */
  notes: Record<string, number>;
}
const newSeries = (): Series => ({ ok: [], all: [], errors: 0, reasons: {}, notes: {} });
const navSeries = new Map<ScreenName, Series>(SCREENS.map((s) => [s.name, newSeries()]));
const coldSeries = new Map<ScreenName, Series>(SCREENS.map((s) => [s.name, newSeries()]));

function add(into: Series, r: { ms: number; error?: string }): void {
  if (r.error === undefined) {
    into.ok.push(r.ms);
    into.all.push(r.ms);
  } else {
    into.errors++;
    into.reasons[r.error] = (into.reasons[r.error] ?? 0) + 1;
    into.all.push(Math.max(Number.isFinite(r.ms) ? r.ms : 0, TARGET_P95_MS + 1));
  }
}

const msg = (e: unknown): string =>
  (e instanceof Error ? e.message.split('\n')[0] : String(e)) ?? '';

/** 直近に確かめたダッシュボードの期限一覧の件数（aria-rowcount − 1）。結果に記録する。 */
let lastDueRowCount: number | null = null;

/** nav：画面の中の移動を 1 回測る。 */
async function measureNav(
  ctx: BrowserContext,
  screen: Screen,
  state: PerfState,
): Promise<{ ms: number; error?: string }> {
  const page = await ctx.newPage();
  try {
    await settleOnProjects(page);
    const origin0 = await page.evaluate(markPage);
    const api = trackApi(page);
    const t0 = performance.now();
    const moved = await page.evaluate(spaNavigate, screen.path(state));
    try {
      if (!moved) throw new Error('ページの目印がありません（SCR-10 の後で読み込み直された）');
      await waitUntilReady(page, screen, state);
      await page.evaluate(nextPaint);
      await api.done();
    } finally {
      api.stop();
    }
    const ms = performance.now() - t0;
    if (screen.name === 'dashboard') {
      const rc = await page.evaluate(
        () =>
          document.querySelector('.dash-due-scroll table')?.getAttribute('aria-rowcount') ?? null,
      );
      if (rc !== null) lastDueRowCount = Number(rc) - 1;
    }
    // 新しいページの読み込みが起きていないこと
    const same = await page.evaluate(stillSamePage);
    const origin1 = await page.evaluate(() => performance.timeOrigin);
    if (!same || origin1 !== origin0) {
      return { ms, error: '画面の中の移動ではなく、ページが読み込み直された' };
    }
    return { ms };
  } catch (e) {
    return { ms: Number.NaN, error: msg(e) };
  } finally {
    await page.close();
  }
}

/** cold：新しいタブで目的の URL を開いてから終点まで（起動を含む。参考）。 */
async function measureCold(
  ctx: BrowserContext,
  screen: Screen,
  state: PerfState,
): Promise<{ ms: number; error?: string }> {
  const page = await ctx.newPage();
  try {
    const api = trackApi(page);
    const t0 = performance.now();
    try {
      await page.goto(screen.path(state), { waitUntil: 'commit' });
      await waitUntilReady(page, screen, state);
      await page.evaluate(nextPaint);
      await api.done();
    } finally {
      api.stop();
    }
    return { ms: performance.now() - t0 };
  } catch (e) {
    return { ms: Number.NaN, error: msg(e) };
  } finally {
    await page.close();
  }
}

async function newContext(
  browser: Browser,
  loginId: string,
  password: string,
  ip: string,
): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    baseURL: ORIGIN,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    viewport: { width: 1280, height: 1000 },
    // X-Forwarded-For は接続元 IP ごとの回数制限を、利用者ごとに分けるためのもの。文脈が出す要求すべてに付くので、画面が別の origin へ
    // 要求を出していないことを下の監視で確かめる（出していれば、結果の終了コードを 1 にする。SECG-004）
    extraHTTPHeaders: { 'x-forwarded-for': ip },
  });
  ctx.on('request', (r) => {
    const u = r.url();
    // origin（スキーム・ホスト・ポート）の完全一致で比べる（前方一致だと 3200 と 32000 を区別できない。SECG-005・RVG-018）
    const o = new URL(u);
    if (o.protocol !== 'data:' && o.protocol !== 'blob:' && o.origin !== ORIGIN) {
      offOrigin.add(o.host);
    }
  });
  // 画面ではなく API でログインし、Cookie を文脈に持たせる（ログインの時間は計測に入れない）
  // 3xx は追わない（maxRedirects: 0。転送で別の宛先へ送らない。SEC-198・RVF-067）。3xx は下の判定で失敗になる
  const res = await ctx.request.post('/api/v1/auth/login', {
    data: { loginId, password },
    headers: { origin: ORIGIN },
    maxRedirects: 0,
  });
  if (res.status() !== 200) throw new Error(`ログイン失敗 ${loginId}: HTTP ${res.status()}`);
  return ctx;
}

/** ダッシュボードの対象の担当者：期限切れ＋期限間近の件数が最も多い担当者（指定があればそれ）。 */
async function pickDashboardUser(state: PerfState): Promise<{ loginId: string; dueRows: number }> {
  const given = argOf('dashboard-user');
  let best = { loginId: given ?? state.members[0] ?? '', dueRows: -1 };
  const candidates = given === undefined ? state.members : [given];
  for (const [i, loginId] of candidates.entries()) {
    const res = await perfFetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'x-forwarded-for': `10.51.0.${(i % 250) + 1}`,
      },
      body: JSON.stringify({ loginId, password: state.password }),
    });
    if (res.status !== 200) continue;
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-sid='));
    if (cookie === undefined) continue;
    const dash = await perfFetch(`${baseUrl}/api/v1/views/dashboard`, {
      headers: {
        cookie: cookie.split(';')[0] as string,
        'x-forwarded-for': `10.51.0.${(i % 250) + 1}`,
      },
    });
    if (dash.status !== 200) continue;
    const j = (await dash.json()) as { overdue: { count: number }; dueSoon: { count: number } };
    const rows = j.overdue.count + j.dueSoon.count;
    if (rows > best.dueRows) best = { loginId, dueRows: rows };
  }
  return best;
}

async function runMode(
  kind: 'nav' | 'cold',
  state: PerfState,
  ctx: BrowserContext,
  dashCtx: BrowserContext,
): Promise<void> {
  const iterations = kind === 'nav' ? NAV_ITERATIONS : COLD_ITERATIONS;
  const into = kind === 'nav' ? navSeries : coldSeries;
  const rng = createRng(kind === 'nav' ? 21 : 22);
  const quota = new Map(SCREENS.map((s) => [s.name, iterations]));
  for (;;) {
    const remaining = SCREENS.filter((s) => (quota.get(s.name) ?? 0) > 0);
    if (remaining.length === 0) break;
    const screen = rng.pick(remaining);
    quota.set(screen.name, (quota.get(screen.name) ?? 0) - 1);
    // ダッシュボードだけは、期限一覧が最も長い担当者の文脈で測る
    const c = screen.name === 'dashboard' ? dashCtx : ctx;
    const r =
      kind === 'nav' ? await measureNav(c, screen, state) : await measureCold(c, screen, state);
    add(into.get(screen.name) as Series, r);
    if (THINK_MS > 0) await sleep(THINK_MS * (0.5 + rng.next()));
  }
}

function table(
  title: string,
  m: Map<ScreenName, Series>,
  judged: boolean,
): { rows: string[]; ng: boolean; json: Record<string, unknown> } {
  const rows = [
    title,
    '画面                      件数 誤り   min   p50   p90   p95   p99   max  目標        判定',
  ];
  const json: Record<string, unknown> = {};
  let ng = false;
  const f = (n: number): string => (Number.isNaN(n) ? '-' : n.toFixed(0)).padStart(5);
  for (const [name, s] of m) {
    if (s.all.length === 0) continue;
    const st = summarize(s.all, s.errors);
    const judge = judged ? (st.p95 <= TARGET_P95_MS ? 'OK' : 'NG') : '参考';
    if (judged && judge === 'NG') ng = true;
    if (name === 'dashboard' && lastDueRowCount !== null) s.notes['dueRowCount'] = lastDueRowCount;
    json[name] = { ...st, okCount: s.ok.length, reasons: s.reasons, notes: s.notes, judge };
    rows.push(
      `${name.padEnd(22)} ${String(st.count).padStart(6)} ${String(st.errors).padStart(4)} ${f(st.min)} ${f(st.p50)} ${f(st.p90)} ${f(st.p95)} ${f(st.p99)} ${f(st.max)}  ${judged ? `p95 ≤${TARGET_P95_MS}` : '-'.padEnd(10)}  ${judge}`,
    );
    for (const [reason, n] of Object.entries(s.reasons)) rows.push(`    誤り ${n} 回：${reason}`);
  }
  return { rows, ng, json };
}

async function main(): Promise<void> {
  const state = await loadPerfState();
  process.stdout.write(
    `送信先 ${ORIGIN}／表示完了の計測／mode=${MODE}／nav 各 ${NAV_ITERATIONS} 回・cold 各 ${COLD_ITERATIONS} 回／計測者 1 名（1280×1000）\n`,
  );
  const health = await perfFetch(`${baseUrl}/healthz`).catch(() => null);
  if (health === null || health.status >= 300)
    throw new Error(`${baseUrl} に接続できません。pnpm perf:serve を起動してください`);
  const page0 = await perfFetch(`${baseUrl}/`).catch(() => null);
  if (page0 === null || !(page0.headers.get('content-type') ?? '').includes('html')) {
    throw new Error(
      '画面が配信されていません。pnpm perf:serve を WEB_DIST_DIR=<画面の dist> 付きで起動してください',
    );
  }
  const dash = await pickDashboardUser(state);
  process.stdout.write(`ダッシュボードの対象の担当者：期限切れ＋期限間近 ${dash.dueRows} 行\n`);

  const browser = await chromium.launch({ channel: 'chrome' });
  const t0 = new Date();
  const chromeVersion = browser.version();
  try {
    const ctx = await newContext(browser, state.members[0] as string, state.password, '10.50.0.1');
    const dashCtx = await newContext(browser, dash.loginId, state.password, '10.50.0.2');
    if (START_AFTER_S > 0) {
      process.stdout.write(`背景の暖機を待ちます（${START_AFTER_S} 秒）\n`);
      await sleep(START_AFTER_S * 1000);
    }
    if (MODE === 'nav' || MODE === 'all') await runMode('nav', state, ctx, dashCtx);
    if (MODE === 'cold' || MODE === 'all') await runMode('cold', state, ctx, dashCtx);
    await ctx.close();
    await dashCtx.close();
  } finally {
    await browser.close();
  }

  const nav = table(
    '【画面の移動（NFR-001 の合否。失敗・時間切れは 2,001 ms 以上として p95 に入れる）】単位 ms',
    navSeries,
    true,
  );
  const cold = table('【起動を含む（参考。合否に使わない）】単位 ms', coldSeries, false);
  if (MODE !== 'cold') process.stdout.write(`${nav.rows.join('\n')}\n`);
  if (MODE !== 'nav') process.stdout.write(`${cold.rows.join('\n')}\n`);

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const file = resolve(OUTPUT_DIR, `${t0.toISOString().replace(/[:.]/g, '-')}-${LABEL}.json`);
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        startedAt: t0.toISOString(),
        kind: 'render',
        label: LABEL,
        target: ORIGIN,
        mode: MODE,
        iterations: { nav: NAV_ITERATIONS, cold: COLD_ITERATIONS },
        startAfterS: START_AFTER_S,
        dashboardUserDueRows: dash.dueRows,
        environment: {
          measurer: 'Chrome（PC にインストール済み）・1 名・1280×1000',
          chrome: chromeVersion,
          cpu: `${cpus()[0]?.model ?? '?'} × ${cpus().length}`,
          memoryGB: Math.round(totalmem() / 1024 ** 3),
          node: process.version,
        },
        note: 'nav＝画面の中の移動（合否）。cold＝起動を含む（参考）。localhost の予備測定は合否に使わない',
        nav: nav.json,
        cold: cold.json,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  process.stdout.write(`結果：${file}\n`);
  if (offOrigin.size > 0) {
    process.stdout
      .write(`警告：送信先以外への要求がありました（${[...offOrigin].join('、')}）。X-Forwarded-For が付いた可能性があります（終了コード 1）
`);
    process.exitCode = 1;
  }
  if (MODE !== 'cold' && nav.ng) {
    process.stdout.write('判定：NG あり（終了コード 1）\n');
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `perf:render に失敗しました：${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
