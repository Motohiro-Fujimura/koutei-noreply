/**
 * TC-238（工程F0）：ガントのキーボード編集中に「閲覧のみ」へ切り替わったときの実ブラウザの動き（RVT-010・011）。
 * 確かめること：① 棒が元の日付に戻るか ② 通知が「閲覧のみに切り替わったため、日程の変更を取り消しました。」か
 * （先に「取り消しました。」が出ないか）③ 焦点がどこにあるか.
 * 切り替えの作り方：(a) 画面幅を 375px にして phone にする、(b) 予告の［続ける］でセッションを取り直し、応答の役割を viewer に差し替える。
 * (e) は 375px と PC の幅を行き来したときの列・幅・表示モード（key から phone・readonly を外した後の確認）。画像は .output/gantt/ に出す。
 * 結果は console に出し、BUG-001.md に記録する。
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { E2E_DIR } from '../support/env.js';
import { sql } from '../support/db.js';
import { messages } from '../support/messages.js';
import { advanceBrowserClock, ageSessions, installBrowserClock } from '../support/time.js';
import { expect, test } from '../fixtures/index.js';

const TASK_NAME = 'E2Eガント通常';

async function datesOf(id: string): Promise<{ s: string; e: string }> {
  const r = (
    await sql(
      `SELECT to_char(planned_start_date,'YYYY-MM-DD') AS s, to_char(planned_end_date,'YYYY-MM-DD') AS e FROM tasks WHERE id = $1`,
      [id],
    )
  )[0];
  return { s: String(r?.['s']), e: String(r?.['e']) };
}

interface Observed {
  notices: string[];
  barRestored: boolean;
  sameElement: boolean;
  focus: string;
  labelBefore: string | null;
  labelAfter: string | null;
}

/** 編集に入って ← → で動かし、切り替えを起こして、結果を集める。 */
async function run(
  page: Page,
  projectId: string,
  taskId: string,
  trigger: () => Promise<void>,
): Promise<Observed> {
  await page.goto(`/gantt?project=${projectId}`);
  const bar = page.locator(`.wx-bar[aria-label^="${TASK_NAME}。"]`);
  await expect(bar).toBeVisible();
  const labelBefore = await bar.getAttribute('aria-label');
  const before = await datesOf(taskId);
  await bar.evaluate((el) => el.setAttribute('data-probe', '1'));
  await bar.focus();
  const status = page.getByRole('status').first();
  await page.keyboard.press('Space');
  await expect(status).toContainText('編集中');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(bar).not.toHaveAttribute('aria-label', labelBefore ?? '');
  // 通知欄の文の変化をすべて記録する
  await status.evaluate((el) => {
    const w = window as unknown as { __log: string[] };
    w.__log = [];
    new MutationObserver(() => w.__log.push(el.textContent ?? '')).observe(el, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  await trigger();
  await page.waitForTimeout(3000);
  const notices = await page.evaluate(() => (window as unknown as { __log: string[] }).__log);
  const after = page.locator(`.wx-bar[aria-label^="${TASK_NAME}。"]`);
  const labelAfter = await after.first().getAttribute('aria-label');
  const sameElement = (await page.locator('[data-probe="1"]').count()) > 0;
  const focus = await page.evaluate(() => {
    const a = document.activeElement;
    if (a === null) return 'null';
    return `${a.tagName.toLowerCase()}${a.className ? `.${String(a.className).split(' ')[0]}` : ''}${
      a.getAttribute('aria-label')
        ? `[aria-label="${a.getAttribute('aria-label')?.slice(0, 20)}…"]`
        : ''
    }`;
  });
  const db = await datesOf(taskId);
  return {
    notices,
    barRestored: labelAfter === labelBefore,
    sameElement,
    focus,
    labelBefore,
    labelAfter,
    ...(JSON.stringify(db) === JSON.stringify(before)
      ? {}
      : { notices: [...notices, 'DB が変わった'] }),
  };
}

/** セッションの応答の役割を差し替える（既定は何もしない）。 */
async function roleSwitch(page: Page): Promise<{ setViewer: () => void }> {
  let viewer = false;
  await page.route('**/api/v1/auth/session', async (route) => {
    const res = await route.fetch();
    if (!viewer || res.status() !== 200) return route.fulfill({ response: res });
    const json = (await res.json()) as { user: { role: string } };
    json.user.role = 'viewer';
    return route.fulfill({ response: res, json });
  });
  return {
    setViewer: () => {
      viewer = true;
    },
  };
}

test.describe('[TC-238] 編集中に閲覧のみへ切り替わる（実ブラウザ）', () => {
  test('(a) 画面幅が phone に切り替わる', async ({ page, loginAs, state }) => {
    const task = state.ganttTasks.find((t) => t.name === TASK_NAME);
    if (task === undefined) throw new Error('試験データがありません');
    await loginAs(page, 'admin');
    const o = await run(page, state.projects.gantt.id, task.id, async () => {
      await page.setViewportSize({ width: 375, height: 800 });
    });
    console.log('[TC-238 (a) phone]', JSON.stringify(o));
    test.info().annotations.push({ type: 'TC-238 (a)', description: JSON.stringify(o) });
    expect(o.notices).not.toContain('DB が変わった');
    expect(o.barRestored).toBe(true);
    expect(o.notices[0]).toBe(messages.gantt.edit.cancelledReadonly); // 先に「取り消しました。」が出ない
    expect(o.sameElement).toBe(true);
    expect(o.focus).toContain('wx-');
  });

  test('(b) 予告ダイアログの［続ける］で役割が viewer に変わる（現行の key）', async ({
    page,
    loginAs,
    state,
  }) => {
    const task = state.ganttTasks.find((t) => t.name === TASK_NAME);
    if (task === undefined) throw new Error('試験データがありません');
    await installBrowserClock(page);
    await loginAs(page, 'memberA', { reuse: false });
    const sw = await roleSwitch(page);
    const o = await run(page, state.projects.gantt.id, task.id, async () => {
      // 画面の中でセッションが取り直されるのは［続ける］だけ。予告を出して押す（そのとき役割が viewer に変わる）
      expect(await ageSessions(56 * 60_000, state.accounts.memberA.loginId)).toBeGreaterThan(0);
      await advanceBrowserClock(page, 56 * 60_000);
      await expect(
        page.getByRole('alertdialog', { name: messages.auth.expiry.idleTitle }),
      ).toBeVisible({ timeout: 30_000 });
      sw.setViewer();
      await page.getByRole('button', { name: messages.auth.expiry.keep, exact: true }).click();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
    });
    console.log('[TC-238 (b) 続ける]', JSON.stringify(o));
    test.info().annotations.push({ type: 'TC-238 (b)', description: JSON.stringify(o) });
    expect(o.notices).not.toContain('DB が変わった');
    // 予告のダイアログへ焦点が移った時点で先に編集が取り消される（設計どおり）。棒は元に戻り、要素は同じまま
    expect(o.barRestored).toBe(true);
    expect(o.sameElement).toBe(true);
    expect(o.notices[0]).toBe(messages.gantt.edit.cancelled);
  });

  test('(e) 375px と PC の幅を行き来しても、列・幅・表示モードが正しく切り替わり、表示が崩れない', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    await page.goto(`/gantt?project=${state.projects.gantt.id}`);
    const bar = page.locator(`.wx-bar[aria-label^="${TASK_NAME}。"]`);
    await expect(bar).toBeVisible();
    const probe = () =>
      page.evaluate(() => {
        const grid = document.querySelector<HTMLElement>('#gantt-host .wx-grid');
        const chart = document.querySelector<HTMLElement>('#gantt-host .wx-chart');
        const host = document.querySelector('#gantt-host') as HTMLElement;
        return {
          grid: grid ? Math.round(grid.getBoundingClientRect().width) : 0,
          chart: chart ? Math.round(chart.getBoundingClientRect().width) : 0,
          host: Math.round(host.getBoundingClientRect().width),
          bars: document.querySelectorAll('.wx-bar').length,
          overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          todayLine: document.querySelectorAll('[data-testid="today-line"]').length,
        };
      });
    const dir = join(E2E_DIR, '.output', 'gantt');
    mkdirSync(dir, { recursive: true });
    const log: Record<string, unknown> = {};
    for (const [label, w, h] of [
      ['1-pc', 1280, 800],
      ['2-phone', 375, 800],
      ['3-pc-again', 1280, 800],
      ['4-phone-again', 375, 800],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(1500);
      await expect(bar).toBeVisible();
      log[label] = await probe();
      await page.screenshot({ path: join(dir, `gantt-${label}.png`) });
    }
    console.log('[TC-238 (e) 幅の行き来]', JSON.stringify(log));
    test.info().annotations.push({ type: 'TC-238 (e)', description: JSON.stringify(log) });
    const l = log as Record<
      string,
      { grid: number; host: number; overflowX: number; bars: number }
    >;
    expect(l['1-pc']?.grid).toBeGreaterThan(100); // PC は列（タスク名など）の表がある
    expect(l['2-phone']?.grid ?? 0).toBeLessThan(l['1-pc']?.grid ?? 0); // phone は表を隠す（chart 表示）
    expect(l['3-pc-again']?.grid).toBe(l['1-pc']?.grid); // PC に戻ると元の幅
    expect(l['4-phone-again']?.grid).toBe(l['2-phone']?.grid);
    for (const v of Object.values(l)) {
      expect(v.bars).toBeGreaterThan(0);
      expect(v.overflowX).toBeLessThanOrEqual(1);
    }
  });
});
