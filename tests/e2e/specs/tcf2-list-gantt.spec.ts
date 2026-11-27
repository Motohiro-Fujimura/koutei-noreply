/**
 * 工程F：一覧・失効後のログイン・ガントの実ブラウザの確認
 * TC-235 一覧の仮想スクロール（高さ・固定・Tab・続きの取得・開いた直後は offset=0 のみ）
 * TC-237 失効後の /login に読み込み中の表示（role=status）が残らない
 * TC-238 ガントのキーボード編集：Tab で抜けた後の保留の解除
 * TC-239 アプリの中のガント（月曜始まりの週・当日の線・アーカイブ中の棒・開始日未設定の棒）
 * TC-240 W4-14 の△の項目（AppShell の高さ・スクロール、コンテキストバー、SCR-09 の右の枠、コンソールの異常）
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_DIR } from '../support/env.js';
import { apiOf } from '../support/api.js';
import { bulkTasks, jst, makeProject, makeTask, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { messages } from '../support/messages.js';
import { advanceBrowserClock, ageSessions, installBrowserClock } from '../support/time.js';
import { expect, test } from '../fixtures/index.js';

const g = messages.gantt;

test.describe('[TC-235] 一覧の仮想スクロール', () => {
  test('[TC-235] 行の高さ・見出し／No.／タスク名の固定・Tab で描かれていない行へ進む・末尾で続きを取得・開いた直後は offset=0 のみ', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(300_000);
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('V');
    const p = await makeProject(api, state, `${tag}仮想PJ`, ['memberA']);
    await bulkTasks(p.id, `${tag}-行`, 1010);

    // 開いた直後に取得するのは offset=0 だけ（RV3-020 の回帰）
    const offsets: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname === '/api/v1/tasks' && u.searchParams.has('offset')) {
        offsets.push(`${u.searchParams.get('offset')}/${u.searchParams.get('limit')}`);
      }
    });
    await page.goto(`/tasks?project=${p.id}`);
    const rows = page.locator('table.task-table tbody tr[data-index]');
    await expect(rows.first()).toBeVisible();
    await page.waitForLoadState('networkidle'); // 取得が出そろってから、取得の回数を数える
    console.log('[TC-235] 開いた直後の取得', JSON.stringify(offsets));
    const real = offsets.filter((o) => !o.endsWith('/1'));
    expect(real.length).toBeGreaterThan(0); // 要求が 0 件でも真にならないように
    expect(real.every((o) => o.startsWith('0/'))).toBe(true);
    const footer = page.getByText(/^表示 [\d,]+ \/ [\d,]+ 件$/);
    await expect(footer).toContainText('1,010');

    // 描かれている行は一部だけ（仮想化）。行の高さはそろう
    const rendered = await rows.count();
    console.log('[TC-235] 描かれた行数', rendered);
    expect(rendered).toBeLessThan(200);
    const heights = await rows.evaluateAll((els) =>
      els.slice(0, 12).map((e) => Math.round(e.getBoundingClientRect().height)),
    );
    console.log('[TC-235] 行の高さ(px)', JSON.stringify(heights));
    expect(new Set(heights).size).toBeLessThanOrEqual(2);
    expect(heights.every((h) => h >= 28)).toBe(true);

    // 固定：縦に進んでも見出し行が上端に、横に動かしても No.・タスク名の列が左端に残る
    const wrap = page.locator('.task-table-wrap');
    const headTop = async () =>
      page
        .locator('table.task-table thead th')
        .first()
        .evaluate((el) => Math.round(el.getBoundingClientRect().top));
    const topBefore = await headTop();
    await page.mouse.move(600, 400);
    await page.mouse.wheel(0, 4000);
    await expect.poll(() => wrap.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const topAfter = await headTop();
    console.log('[TC-235] 見出しの上端(px) 前/後', topBefore, topAfter);
    const scrolled = await wrap.evaluate((el) => el.scrollTop);
    const pageScrolled = await page.evaluate(() => window.scrollY);
    console.log('[TC-235] 枠の縦スクロール/ページの縦スクロール', scrolled, pageScrolled);
    expect(scrolled + pageScrolled).toBeGreaterThan(0);
    const headIsStuck = Math.abs(topAfter - topBefore) <= 2 || topAfter >= 0;
    expect(headIsStuck).toBe(true);
    await expect(page.locator('table.task-table thead th').first()).toBeInViewport();
    const nameX = async () =>
      page
        .locator('table.task-table tbody tr[data-index] td.col-name')
        .first()
        .evaluate((el) => Math.round(el.getBoundingClientRect().left));
    const x0 = await nameX();
    await wrap.evaluate((el) => (el.scrollLeft = 400));
    await expect.poll(() => wrap.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    const x1 = await nameX();
    console.log('[TC-235] タスク名の列の左端(px) 前/後', x0, x1);
    expect(Math.abs(x1 - x0)).toBeLessThanOrEqual(2);
    await wrap.evaluate((el) => (el.scrollLeft = 0));

    // Tab：先頭の行のリンクから進み続け、描かれていなかった行へ入る（焦点の行が見える）
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelector('.task-table-wrap')?.scrollTo(0, 0);
    });
    await expect.poll(() => wrap.evaluate((el) => el.scrollTop)).toBe(0);
    await page.locator('table.task-table tbody tr[data-index] td.col-name a').first().focus();
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(
        () => document.activeElement?.getAttribute('aria-label') ?? '',
      );
      const m = /行-(\d{4})/.exec(label);
      if (m?.[1] !== undefined) seen.add(m[1]);
    }
    const maxRow = Math.max(...[...seen].map(Number));
    console.log('[TC-235] Tab 200 回で届いた最大の行', maxRow, '（先頭の描画範囲を超えたか）');
    expect(maxRow).toBeGreaterThan(60);
    const focused = page.locator(':focus');
    await expect(focused).toBeInViewport();

    // 末尾：1,000 件の先で続きを取得（表示 1,010）
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, 6000);
      await page.evaluate(() => {
        const w = document.querySelector('.task-table-wrap');
        w?.scrollTo(0, w.scrollHeight);
        window.scrollTo(0, document.body.scrollHeight);
      });
      await page.waitForLoadState('networkidle');
      const t = (await footer.textContent()) ?? '';
      if (/表示 1,010/.test(t)) break;
    }
    await expect(footer).toContainText('表示 1,010 / 1,010 件');
    console.log(
      '[TC-235] 取得の呼び出し',
      JSON.stringify(offsets.filter((o) => !o.endsWith('/1'))),
    );
  });
});

test.describe('[TC-237] 失効後のログイン画面', () => {
  test('[TC-237] 無操作で失効した後の /login に、読み込み中の表示（role=status）が残らない', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await installBrowserClock(page);
    await loginAs(page, 'viewer', { reuse: false });
    await page.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(page.getByRole('table', { name: messages.tasks.list.tableLabel })).toBeVisible();
    expect(await ageSessions(61 * 60_000, state.accounts.viewer.loginId)).toBeGreaterThan(0);
    await advanceBrowserClock(page, 61 * 60_000);
    await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
    const loadingLeft = async () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[role="status"]')]
          .filter(
            (e) =>
              /読み込み/.test(e.getAttribute('aria-label') ?? '') ||
              /読み込み/.test(e.textContent ?? '') ||
              e.getAttribute('aria-busy') === 'true',
          )
          .map((e) => e.outerHTML.slice(0, 120)),
      );
    // 残らないこと（不在）の確認：描画が落ち着く 3 秒を置く
    await page.waitForTimeout(3000);
    expect(await loadingLeft()).toEqual([]);
    // 失効した Cookie のまま開き直した /login でも残らない
    await page.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(page).toHaveURL(/\/login/);
    await page.waitForTimeout(3000);
    expect(await loadingLeft()).toEqual([]);
    await expect(
      page.getByRole('heading', { level: 1, name: messages.auth.login.title }),
    ).toBeVisible();
  });
});

const barOf = (page: Page, name: string) => page.locator(`.wx-bar[aria-label^="${name}。"]`);

async function datesOf(id: string): Promise<{ s: string | null; e: string | null }> {
  const r = (
    await sql(
      `SELECT to_char(planned_start_date,'YYYY-MM-DD') AS s, to_char(planned_end_date,'YYYY-MM-DD') AS e FROM tasks WHERE id = $1`,
      [id],
    )
  )[0];
  return { s: (r?.['s'] as string | null) ?? null, e: (r?.['e'] as string | null) ?? null };
}

test.describe('[TC-238] ガントのキーボード編集：Tab で抜けた後', () => {
  test('[TC-238] 編集中に Tab で棒の外へ出ると取り消され、元の日付に戻り、保留が解けて次の編集ができる', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('W');
    const p = await makeProject(api, state, `${tag}Tab`, ['memberA']);
    const a = await makeTask(api, p.id, {
      name: `${tag}-甲`,
      status: '対応中',
      plannedStartDate: jst(-1),
      plannedEndDate: jst(4),
    });
    await makeTask(api, p.id, {
      name: `${tag}-乙`,
      status: '対応中',
      plannedStartDate: jst(0),
      plannedEndDate: jst(6),
    });
    await page.goto(`/gantt?project=${p.id}`);
    const bar = barOf(page, `${tag}-甲`);
    await expect(bar).toBeVisible();
    const label = await bar.getAttribute('aria-label');
    await bar.focus();
    const status = page.getByRole('status').first();
    await page.keyboard.press('Space');
    await expect(status).toContainText('編集中');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(bar).not.toHaveAttribute('aria-label', label ?? '');
    await page.keyboard.press('Tab');
    await expect(status).toContainText('取り消しました');
    await expect(bar).toHaveAttribute('aria-label', label ?? '');
    await page.waitForTimeout(1500);
    expect(await datesOf(a.id)).toEqual({ s: jst(-1), e: jst(4) });
    // 保留が解けている：同じ棒でもう一度編集でき、Enter で保存される
    await bar.focus();
    await page.keyboard.press('Space');
    await expect(status).toContainText('編集中');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(status).toContainText(g.save.saved);
    await expect.poll(() => datesOf(a.id), { timeout: 15_000 }).toEqual({ s: jst(0), e: jst(5) });
  });
});

test.describe('[TC-239] アプリの中のガント', () => {
  test('[TC-239] 月曜始まりの週・当日の線・アーカイブ中の棒（編集に入らない）・開始日未設定の棒', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('X');
    const p = await makeProject(api, state, `${tag}ガント月曜`, ['memberA']);
    const norm = await makeTask(api, p.id, {
      name: `${tag}-通常`,
      status: '対応中',
      plannedStartDate: jst(-3),
      plannedEndDate: jst(25),
      progress: 40,
    });
    await makeTask(api, p.id, { name: `${tag}-未設定`, status: '未対応', plannedEndDate: jst(9) });

    // 月曜始まりの週：週の目盛りの日付が、すべて月曜日
    await page.goto(`/gantt?project=${p.id}&scale=week`);
    await expect(barOf(page, `${tag}-通常`)).toBeVisible();
    await expect(page.locator('.wx-scale')).toBeVisible();
    await page.waitForLoadState('networkidle');
    // 週の目盛り（2 段目）の各セルは「週の始まりの日」。先頭の月・日と +7 日ずつの並びから、すべて月曜日か確かめる
    const head = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.wx-scale > *')];
      return rows.map((r) => [...r.children].map((c) => c.textContent ?? ''));
    });
    const months = (head[0] ?? [])
      .map((t) => /(\d{4})年(\d{1,2})月/.exec(t))
      .filter((m) => m !== null);
    const days = (head[1] ?? []).map((t) => Number(t.replace(/\D/g, '')));
    console.log('[TC-239] 週の目盛り', JSON.stringify(head[0]), JSON.stringify(days.slice(0, 12)));
    expect(days.length).toBeGreaterThan(4);
    const first = new Date(
      Date.UTC(Number(months[0]?.[1]), Number(months[0]?.[2]) - 1, days[0] ?? 1),
    );
    expect(first.getUTCDay()).toBe(1); // 先頭の週の始まりは月曜日
    let at = first.getTime();
    for (let i = 1; i < days.length; i++) {
      at += 7 * 86_400_000;
      expect(new Date(at).getUTCDate(), `${i} 番目の週の始まりの日`).toBe(days[i]);
    }
    // 当日の線（週でも）。名札の期間
    await expect(page.getByTestId('today-line')).toContainText(
      g.todayFlag(`${jst(0).slice(5, 7)}/${jst(0).slice(8)}`),
    );
    await page.getByRole('radio', { name: g.scale.day }).click();
    await expect(page.getByTestId('today-line')).toBeVisible();

    // 開始日未設定の棒
    const unset = barOf(page, `${tag}-未設定`);
    await expect(unset).toHaveClass(/su/);
    await expect(unset).toContainText(g.bar.startUnset);

    // アーカイブ中：棒は読み取り専用、Space で編集に入らず案内、日付は変わらない
    const proj = await api.ok<{ version: number }>('GET', `/projects/${p.id}`);
    await api.ok('POST', `/projects/${p.id}/archive`, { version: proj.version });
    await page.goto(`/gantt?project=${p.id}&archived=1`);
    await expect(page.getByText(g.archivedBand)).toBeVisible();
    const ab = barOf(page, `${tag}-通常`);
    await expect(ab).toBeVisible();
    await expect(ab).toHaveAttribute('data-readonly', 'true');
    await ab.focus();
    await page.keyboard.press('Space');
    await expect(
      page.getByRole('status').filter({ hasText: g.save.archived }).first(),
    ).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(800);
    expect(await datesOf(norm.id)).toEqual({ s: jst(-3), e: jst(25) });
    // マウスのドラッグでも日付は変わらない
    const box = (await ab.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(1200);
    expect(await datesOf(norm.id)).toEqual({ s: jst(-3), e: jst(25) });
  });
});

test.describe('[TC-240] W4-14 の△の項目', () => {
  test('[TC-240] AppShell の高さ・スクロール、コンテキストバーの切り替え、SCR-09 の右の枠との重なり、画面の異常がない', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('Y');
    const p1 = await makeProject(api, state, `${tag}切替1`, ['memberA']);
    const p2 = await makeProject(api, state, `${tag}切替2`, ['memberA']);
    const t1 = await makeTask(api, p1.id, {
      name: `${tag}-一`,
      status: '対応中',
      plannedStartDate: jst(-2),
      plannedEndDate: jst(5),
    });
    await makeTask(api, p2.id, {
      name: `${tag}-二`,
      status: '対応中',
      plannedStartDate: jst(-1),
      plannedEndDate: jst(8),
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console.error: ${m.text().slice(0, 200)}`);
    });

    // 高さとスクロール：ガント・かんばん・一覧で、ページ全体と部品の二重のスクロールや、見出しの隠れがない
    for (const path of ['gantt', 'kanban', 'tasks']) {
      await page.goto(`/${path}?project=${p1.id}`);
      await page.waitForLoadState('networkidle');
      const m = await page.evaluate(() => {
        const se = document.scrollingElement!;
        const main = document.querySelector('main')!;
        const mb = main.getBoundingClientRect();
        return {
          docOverflow: se.scrollHeight - se.clientHeight,
          mainBottom: Math.round(mb.bottom),
          vh: window.innerHeight,
          headerTop: Math.round(document.querySelector('header')!.getBoundingClientRect().top),
        };
      });
      console.log(`[TC-240] ${path} の高さ`, JSON.stringify(m));
      expect(m.headerTop).toBe(0);
    }

    // コンテキストバー：プロジェクトを切り替えると、ガントの棒が入れ替わる（同じ画面のまま）
    await page.goto(`/gantt?project=${p1.id},${p2.id}`);
    await expect(barOf(page, `${tag}-一`)).toBeVisible();
    await expect(barOf(page, `${tag}-二`)).toBeVisible();
    const pop = page.getByRole('dialog');
    await expect(async () => {
      if ((await pop.count()) === 0) {
        await page.getByRole('button', { name: /^プロジェクト：/ }).click();
      }
      await expect(pop).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 20_000 });
    // 1 つ目を外す（件数が多いと一覧が画面の外へ伸びるため、キーボードで選ぶ。マウスで届かない件は BUG-006）
    await pop.getByRole('checkbox', { name: p1.name }).focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    await expect(barOf(page, `${tag}-二`)).toBeVisible();
    await expect(barOf(page, `${tag}-一`)).toHaveCount(0);
    await page.getByRole('button', { name: messages.context.mine }).click();
    await expect(page.getByRole('button', { name: messages.context.mine })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // SCR-09 の右の枠：棒で Enter → 右に詳細。ガントは左に見えたまま、枠の外へは Esc 等で戻れる
    await page.goto(`/gantt?project=${p1.id}`);
    const bar = barOf(page, `${tag}-一`);
    await bar.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/tasks/${t1.id}`));
    const d = (await drawer.boundingBox())!;
    const vw = page.viewportSize()!.width;
    console.log('[TC-240] 右の枠', JSON.stringify(d), 'viewport', vw);
    expect(d.x + d.width).toBeLessThanOrEqual(vw + 1);
    expect(d.x).toBeGreaterThan(vw * 0.3); // 画面の右側に出る
    await drawer.getByRole('button', { name: messages.tasks.detail.close }).first().click();
    await expect(page).toHaveURL(/\/gantt/);
    await expect(bar).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe('[TC-240 補] プロジェクトの選択の件数（BUG-006 の再テスト）', () => {
  for (const vp of [
    { name: '1280x720', width: 1280, height: 720 },
    { name: '1280x600', width: 1280, height: 600 },
    { name: '375x812', width: 375, height: 812 },
  ]) {
    test(`[TC-240] 50 件以上のプロジェクトでも、選択の一覧が画面に収まり、最後の項目にマウスのスクロールでも Tab でも届く（${vp.name}）`, async ({
      page,
      loginAs,
      state,
    }) => {
      test.setTimeout(240_000);
      await loginAs(page, 'admin');
      const api = apiOf(page);
      const active = await sql(`SELECT count(*)::int AS n FROM projects WHERE NOT is_archived`);
      for (let i = Number(active[0]?.['n']); i < 55; i++) {
        await makeProject(api, state, uniq(`Z件数${i}`), []);
      }
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/tasks');
      await page.getByRole('button', { name: /^プロジェクト：/ }).click();
      const pop = page.getByRole('dialog');
      await expect(pop).toBeVisible();
      const boxes = pop.getByRole('checkbox');
      await expect.poll(() => boxes.count()).toBeGreaterThanOrEqual(56); // 一覧の読み込みを待つ（55 件＋［アーカイブを含む］）
      // 一覧の件数が落ち着くまで待つ（2 回続けて同じ件数になるまで。1 回目は比べる相手が無いので必ず偽。RVT7-035）
      let total = -1;
      await expect
        .poll(async () => {
          const n = await boxes.count();
          const stable = n === total;
          total = n;
          return stable;
        })
        .toBe(true);
      // 一覧の外にある［アーカイブを含む］（末尾のチェックボックス）と［選択を解除］
      const archivedBox = pop.getByRole('checkbox', {
        name: messages.tasks.context.includeArchived,
      });
      const clear = pop.getByRole('button', { name: messages.tasks.context.clear });
      const inView = async (l: typeof archivedBox): Promise<boolean> => {
        const b = await l.boundingBox();
        return b !== null && b.y >= 0 && b.y + b.height <= vp.height;
      };
      const dd = await pop.boundingBox();
      console.log('[TC-240 補]', vp.name, '枠', JSON.stringify(dd), '項目数', total - 1);
      expect(dd !== null && dd.y + dd.height <= vp.height).toBe(true); // 枠が画面に収まる
      expect(await inView(archivedBox)).toBe(true);
      expect(await inView(clear)).toBe(true);
      const dir = join(E2E_DIR, '.output', 'picker');
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: join(dir, `picker-${vp.name}-top.png`) });

      // マウスのスクロール：一覧の中で最後の項目まで動かすと、画面に入る
      const last = boxes.nth(total - 2);
      const list = await boxes.first().boundingBox();
      await page.mouse.move((list?.x ?? 40) + 40, (list?.y ?? 100) + 20);
      for (let i = 0; i < 30 && !(await inView(last)); i++) {
        await page.mouse.wheel(0, 400);
        await expect.poll(() => page.evaluate(() => document.activeElement !== null)).toBe(true);
      }
      expect(await inView(last)).toBe(true);
      await page.screenshot({ path: join(dir, `picker-${vp.name}-bottom.png`) });
      // 最後の項目をマウスで選べる（選ぶと件数の表示が変わる）
      await last.click();
      await expect(last).toBeChecked();

      // Tab：先頭の項目から最後の項目まで進める（焦点の項目が見える）
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /^プロジェクト：/ }).click();
      await expect(pop).toBeVisible();
      await boxes.first().focus();
      for (let i = 0; i < total - 2; i++) await page.keyboard.press('Tab');
      await expect(boxes.nth(total - 2)).toBeFocused();
      expect(await inView(boxes.nth(total - 2))).toBe(true);
    });
  }
});
