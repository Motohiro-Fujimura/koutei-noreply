// CSP に違反せずに動くかを、実ブラウザ（Chrome）で確かめる（SEC-092 ②・SEC-018・RV7-005。インクリメント7）。
// ビルド済みの dist（pnpm build の後）を、本番と同じ CSP のヘッダーつきで配り、API は模擬の応答で、
// 主な画面を開いて securitypolicyviolation と外部への通信を集める。違反があれば終了コード 1。
//
// CSP の値は @app/shared の CONTENT_SECURITY_POLICY（API と同じ一つの値）から読む。このファイルには書かない。
// 定数がまだ無い・文字列でないときは、確認できないので終了コード 2（「値の確認に失敗」）。
//
// 使い方（apps/web で）：pnpm build && pnpm check:csp
// 終了コード：0 = 合格、1 = CSP の違反または外部への通信あり、2 = 実行の準備ができない（Chrome・定数・dist）。
// 環境変数：
//   CHROME_PATH        Chrome の場所（既定は OS ごとの標準の場所。CI では setup-chrome の出力など）
//   CHROME_NO_SANDBOX  1 にすると --no-sandbox を付ける（コンテナで root 実行する場合のみ）
//   CSP_CHECK_PORT     配信に使うポート（既定 5197）
//   EXPECT_BUILD_ID    指定すると、dist/index.html の <meta name="build-id"> がこの値であることも確かめる
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, preview } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
let chromium;
try {
  ({ chromium } = createRequire(path.join(root, 'package.json'))('playwright-core'));
} catch {
  console.error('playwright-core が見つかりません。ルートで pnpm install を実行してください。');
  process.exit(2);
}

// @app/shared は TypeScript のソースで配られるため、vite の SSR 読み込みで取り出す
async function loadCsp() {
  const vite = await createServer({
    root,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  try {
    const mod = await vite.ssrLoadModule('@app/shared');
    const value = mod.CONTENT_SECURITY_POLICY;
    return Array.isArray(value) ? value.join('; ') : value;
  } finally {
    await vite.close();
  }
}
const CSP = await loadCsp().catch((e) => {
  console.error('@app/shared を読めません:', e instanceof Error ? e.message : e);
  return undefined;
});
if (typeof CSP !== 'string' || CSP === '') {
  console.error(
    '@app/shared に CONTENT_SECURITY_POLICY がありません（backend の追加待ち。RV7-005 (a)）。CSP の値を確認できないため止めます。',
  );
  process.exit(2);
}
console.log(`CSP: ${CSP}`);

const CHROME =
  process.env.CHROME_PATH ??
  (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/usr/bin/google-chrome');
if (!existsSync(CHROME)) {
  console.error(`Chrome が見つかりません: ${CHROME}（環境変数 CHROME_PATH で指定してください）`);
  process.exit(2);
}
const distIndex = path.join(root, 'dist', 'index.html');
if (!existsSync(distIndex)) {
  console.error('dist がありません。先に pnpm build を実行してください。');
  process.exit(2);
}

// ビルド ID の meta（smoke が読む。RV7-010）が出ているか
const metaMatch = /<meta\s+name="build-id"\s+content="([^"]*)"/.exec(
  readFileSync(distIndex, 'utf8'),
);
let failed = false;
if (!metaMatch) {
  console.log('NG  dist/index.html に <meta name="build-id"> がありません');
  failed = true;
} else if (process.env.EXPECT_BUILD_ID && metaMatch[1] !== process.env.EXPECT_BUILD_ID) {
  console.log(`NG  build-id が違います: ${metaMatch[1]}（期待 ${process.env.EXPECT_BUILD_ID}）`);
  failed = true;
} else {
  console.log(`OK  build-id の meta: ${metaMatch[1]}`);
}

const ME = '11111111-1111-4111-8111-111111111111';
const session = (state) => ({
  user: { id: ME, loginId: 'admin', displayName: '管理者', role: 'admin' },
  state,
  csrfToken: 'csrf',
  idleTimeoutSeconds: 3600,
  idleExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
  absoluteExpiresAt: new Date(Date.now() + 12 * 3600_000).toISOString(),
  cursor: 1,
});
const json = (body, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});
const problem = (status, code) => ({
  status,
  contentType: 'application/problem+json',
  body: JSON.stringify({ code, status, title: 'x' }),
});
const T1 = '22222222-2222-4222-8222-222222222222';
const P1 = '33333333-3333-4333-8333-333333333333';
const NOW = new Date().toISOString();
const date = (d) => new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10);
const ref = { id: ME, displayName: '管理者' };
const st = { id: 's1', name: '進行中', isDone: false };
const cat = { id: 'c1', name: '開発' };
const EVIL = '<img src=x onerror=alert(1)> タスク';
const project = {
  id: P1,
  name: '試験 <b>プロジェクト</b>',
  category: cat,
  description: EVIL,
  startDate: date(-5),
  endDate: date(30),
  isArchived: false,
  archivedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  lastUpdatedBy: ref,
  version: 1,
};
const task = {
  id: T1,
  project: { id: P1, name: project.name, isArchived: false, category: cat },
  process: { id: 'pr1', name: '設計' },
  name: EVIL,
  status: st,
  plannedStartDate: date(0),
  plannedEndDate: date(5),
  plannedHours: '8.0',
  actualHours: null,
  hoursVariance: null,
  plannedAssignee: ref,
  actualAssignee: null,
  actualStartAt: null,
  actualEndAt: null,
  progress: 30,
  lastUpdatedBy: ref,
  updatedAt: NOW,
  version: 1,
  memo: EVIL,
  createdBy: ref,
  createdAt: NOW,
};
const history = {
  items: [
    {
      id: 1,
      batchId: 'b1',
      occurredAt: NOW,
      actor: ref,
      operation: 'update',
      entity: { type: 'task', id: T1, name: EVIL, isDeleted: false },
      field: 'name',
      oldValue: 'a',
      newValue: EVIL,
      importId: null,
      importTaskCount: null,
    },
  ],
  total: 1,
  limit: 50,
  offset: 0,
};

// name・url・session の状態（null は未ログイン）・act（任意。画面を操作して、操作後の表示も確かめる）
const PAGES = [
  { name: 'SCR-01 ログイン（未ログイン）', url: '/login', state: null },
  { name: 'SCR-02 多要素認証の確認', url: '/login/mfa', state: 'mfa_verification_required' },
  {
    name: 'SCR-03 多要素認証の登録（QR の表示まで）',
    url: '/mfa/enroll',
    state: 'mfa_enrollment_required',
    act: async (page) => {
      await page.locator('input[name="enrollmentCode"]').fill('ABCD2345EFGH6789');
      await page.getByRole('button', { name: /次へ/ }).click();
      await page.getByRole('img').first().waitFor({ timeout: 5000 });
    },
  },
  { name: 'SCR-04 パスワード変更', url: '/password', state: 'ok' },
  { name: 'SCR-05 ダッシュボード', url: '/', state: 'ok' },
  { name: 'SCR-06 タスク一覧', url: '/tasks', state: 'ok' },
  { name: 'SCR-07 かんばん', url: '/kanban', state: 'ok' },
  { name: 'SCR-08 ガント', url: '/gantt', state: 'ok' },
  { name: 'SCR-09 タスク詳細', url: `/tasks/${T1}`, state: 'ok' },
  { name: 'SCR-10 プロジェクト一覧', url: '/projects', state: 'ok' },
  { name: 'SCR-11 プロジェクト詳細', url: `/projects/${P1}`, state: 'ok' },
  { name: 'SCR-12 プロジェクトの変更履歴', url: `/projects/${P1}/history`, state: 'ok' },
  { name: 'SCR-13 CSV 取り込み', url: '/admin/csv-import', state: 'ok' },
  { name: 'SCR-14 ユーザー管理', url: '/admin/users', state: 'ok' },
  { name: 'SCR-15 設定', url: '/admin/settings', state: 'ok' },
  { name: 'SCR-16 お知らせ管理', url: '/admin/notices', state: 'ok' },
  { name: 'SCR-E 見つからない', url: '/no-such-page', state: 'ok' },
];

function mockApi(page, p) {
  return page.route('**/api/v1/**', (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const p2 = url.pathname.replace('/api/v1', '');
    if (p2 === '/auth/session') {
      return route.fulfill(p.state ? json(session(p.state)) : problem(401, 'UNAUTHENTICATED'));
    }
    if (p2 === '/auth/mfa/enroll' && method === 'POST') {
      return route.fulfill(
        json({
          otpauthUri:
            'otpauth://totp/%E5%B7%A5%E7%A8%8B:admin?secret=JBSWY3DPEHPK3PXP&issuer=%E5%B7%A5%E7%A8%8B',
          secret: 'JBSWY3DPEHPK3PXP',
          issuer: '工程',
          accountName: 'admin',
        }),
      );
    }
    if (p2 === '/notices/active') return route.fulfill(json({ items: [] }));
    if (p2 === '/sync')
      return route.fulfill(json({ cursor: 1, buildId: 'dev', changes: [], global: {} }));
    if (p2 === '/views/dashboard') {
      return route.fulfill(
        json({
          cursor: 1,
          today: date(0),
          dueSoonDays: 3,
          overdue: { count: 0, items: [] },
          dueSoon: { count: 0, items: [] },
          projects: [],
          securityEvents: [{ kind: 'admin_created', targetUser: ref, actor: ref, occurredAt: NOW }],
        }),
      );
    }
    if (p2 === '/views/gantt') {
      return route.fulfill(
        json({
          cursor: 1,
          today: date(0),
          dueSoonDays: 3,
          processes: [{ id: 'pr1', projectId: P1, name: '設計', sortOrder: 0 }],
          items: [0, 1, 2].map((i) => ({
            id: 't' + i,
            version: 1,
            projectId: P1,
            projectName: '試験',
            projectIsArchived: false,
            order: i,
            processId: 'pr1',
            name: EVIL + i,
            plannedStartDate: date(i),
            plannedEndDate: date(i + 5),
            status: st,
            progress: 10 * i,
            plannedAssignee: ref,
          })),
        }),
      );
    }
    if (p2 === '/settings') {
      return route.fulfill(
        json({
          cursor: 1,
          today: date(0),
          statuses: [],
          categories: [],
          dueSoonDays: { value: 3, version: 1 },
        }),
      );
    }
    if (p2 === `/tasks/${T1}`) return route.fulfill(json(task));
    if (p2 === `/tasks/${T1}/history`) return route.fulfill(json(history));
    if (p2 === `/projects/${P1}`) return route.fulfill(json(project));
    if (p2 === `/projects/${P1}/history`) return route.fulfill(json(history));
    if (p2 === `/projects/${P1}/members`)
      return route.fulfill(
        json({
          items: [
            {
              user: { id: ME, displayName: '管理者', isActive: true },
              role: 'admin',
              addedAt: NOW,
            },
          ],
        }),
      );
    if (p2 === `/projects/${P1}/processes`)
      return route.fulfill(
        json({
          items: [
            {
              id: 'pr1',
              projectId: P1,
              name: '設計',
              sortOrder: 0,
              version: 1,
              updatedAt: NOW,
              lastUpdatedBy: ref,
              taskCount: 1,
            },
          ],
        }),
      );
    return route.fulfill(json({ items: [], total: 0 }));
  });
}

const port = Number(process.env.CSP_CHECK_PORT ?? 5197);
const server = await preview({
  root,
  configFile: path.join(root, 'vite.config.ts'),
  preview: {
    port,
    strictPort: true,
    host: '127.0.0.1',
    headers: { 'Content-Security-Policy': CSP },
  },
});
const origin = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: process.env.CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : [],
});
try {
  for (const p of PAGES) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const violations = [];
    const external = [];
    await page.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        window.__csp.push(
          `${e.violatedDirective} ${e.blockedURI} ${(e.sample || '').slice(0, 60)}`,
        ),
      );
    });
    page.on('request', (r) => {
      if (!r.url().startsWith(origin) && !r.url().startsWith('data:')) external.push(r.url());
    });
    page.on('console', (m) => {
      if (/Content Security Policy|Refused to/.test(m.text()))
        violations.push(m.text().slice(0, 200));
    });
    await mockApi(page, p);
    await page.goto(origin + p.url);
    await page.waitForTimeout(1500);
    let actError = null;
    if (p.act) {
      try {
        await p.act(page);
        await page.waitForTimeout(500);
      } catch (e) {
        actError = e instanceof Error ? e.message.split('\n')[0] : String(e);
      }
    }
    const inPage = await page.evaluate(() => window.__csp);
    // 例外を設けない：eval の違反も含め、すべて違反として数える（zod は shared で jitless 済み。RV7-005 (b)）
    const all = [...new Set([...inPage, ...violations])];
    const heading = await page.evaluate(
      () => document.querySelector('h1,h2')?.textContent ?? '（見出しなし）',
    );
    const ok = all.length === 0 && external.length === 0 && actError === null;
    if (!ok) failed = true;
    console.log(`${ok ? 'OK ' : 'NG '} ${p.name}  [${heading}]`);
    if (actError) console.log(`     操作の失敗: ${actError}`);
    for (const v of all) console.log(`     違反: ${v}`);
    for (const u of external) console.log(`     外部への通信: ${u}`);
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
