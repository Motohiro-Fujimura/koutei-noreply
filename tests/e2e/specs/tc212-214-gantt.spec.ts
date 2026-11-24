/**
 * TC-212 ガントの表示（REQ-035・036・038・039）
 * TC-213 ガントの操作（REQ-037）
 * TC-214 期限の強調（REQ-040。一覧・かんばん・ガントの 3 画面）
 * 各 TC は自分のプロジェクトを作る。期限間近日数は標準の 3 日。
 */
import type { Locator, Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { jst, makeProject, makeTask, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { messages } from '../support/messages.js';
import { listRow } from '../support/ui.js';
import { expect, test } from '../fixtures/index.js';

const g = messages.gantt;
const t = messages.tasks;

/** yyyy-mm-dd → MM/DD（棒の名札・通知の表記） */
const md = (ymd: string): string => `${ymd.slice(5, 7)}/${ymd.slice(8, 10)}`;

const barOf = (page: Page, name: string): Locator =>
  page.locator(`.wx-bar[aria-label^="${name}。"]`);

async function datesOf(id: string): Promise<{ ps: string | null; pe: string | null }> {
  const r = (
    await sql(
      `SELECT to_char(planned_start_date,'YYYY-MM-DD') AS ps, to_char(planned_end_date,'YYYY-MM-DD') AS pe FROM tasks WHERE id = $1`,
      [id],
    )
  )[0];
  return { ps: (r?.['ps'] as string | null) ?? null, pe: (r?.['pe'] as string | null) ?? null };
}

test.describe('[TC-212] ガントの表示', () => {
  test('[TC-212] 棒・当日の線・期限切れの色・日／週／月・開始日未設定・両方未設定', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('V');
    const p = await makeProject(api, state, `${tag}ガント表示`, ['memberA']);
    const names = {
      normal: `${tag}-通常`,
      over: `${tag}-期限切れ`,
      unset: `${tag}-開始なし`,
      none: `${tag}-日付なし`,
      done: `${tag}-完了`,
    };
    await makeTask(api, p.id, {
      name: names.normal,
      status: '対応中',
      plannedStartDate: jst(-3),
      plannedEndDate: jst(8),
      progress: 30,
    });
    await makeTask(api, p.id, {
      name: names.over,
      status: '対応中',
      plannedStartDate: jst(-15),
      plannedEndDate: jst(-2),
    });
    await makeTask(api, p.id, { name: names.unset, status: '未対応', plannedEndDate: jst(9) });
    await makeTask(api, p.id, { name: names.none, status: '未対応' });
    await makeTask(api, p.id, {
      name: names.done,
      status: '完了',
      plannedStartDate: jst(-20),
      plannedEndDate: jst(-10),
    });

    await page.goto(`/gantt?project=${p.id}`);
    // 棒の両端が予定日（名札に期間が入る。終了日を含む）
    const normal = barOf(page, names.normal);
    await expect(normal).toBeVisible();
    await expect(normal).toHaveAttribute('aria-label', new RegExp(`${md(jst(-3))}.*${md(jst(8))}`));
    await expect(normal).toHaveAttribute('aria-label', /進捗30%/);
    // 当日の線と旗
    const todayLine = page.getByTestId('today-line');
    await expect(todayLine).toBeVisible();
    await expect(todayLine).toContainText(g.todayFlag(md(jst(0))));

    // 期限切れだけ色（種別）が違う。完了は完了の種別
    const over = barOf(page, names.over);
    await expect(over).toHaveClass(/overdue/);
    await expect(over).toHaveAttribute('aria-label', /期限切れ/);
    await expect(normal).not.toHaveClass(/overdue/);
    await expect(barOf(page, names.done)).toHaveClass(/done/);
    const colorOf = (l: Locator) =>
      l.evaluate((el) => {
        const c = getComputedStyle(el);
        return `${c.backgroundColor}|${c.backgroundImage}`;
      });
    expect(await colorOf(over)).not.toBe(await colorOf(normal));

    // 開始日未設定：終了日だけの棒（開始日未設定の表示）
    const unset = barOf(page, names.unset);
    await expect(unset).toBeVisible();
    await expect(unset).toHaveClass(/su/);
    await expect(unset).toContainText(g.bar.startUnset);
    await expect(unset).toHaveAttribute(
      'aria-label',
      new RegExp(`予定開始日が未設定、予定終了日 ${md(jst(9))}`),
    );

    // 両方未設定：棒にならず、「日付未設定」の一覧に出る
    await expect(barOf(page, names.none)).toHaveCount(0);
    const undated = page.locator('details.gantt-undated');
    await expect(undated).toContainText(g.undated.title(1));
    await expect(undated).toContainText(names.none);

    // 日・週・月：目盛りが変わり、同じ期間の棒の幅が縮む（日 > 週 > 月）
    const widthOf = async () => (await normal.boundingBox())?.width ?? 0;
    const day = await widthOf();
    await page.getByRole('radio', { name: g.scale.week }).click();
    await expect(page).toHaveURL(/scale=week/);
    await expect.poll(widthOf).toBeLessThan(day);
    const week = await widthOf();
    await page.getByRole('radio', { name: g.scale.month }).click();
    await expect(page).toHaveURL(/scale=month/);
    await expect.poll(widthOf).toBeLessThan(week);
    // 週・月でも当日の線が出る
    await expect(todayLine).toBeVisible();
    await page.getByRole('radio', { name: g.scale.day }).click();
    await expect.poll(widthOf).toBeGreaterThan(week);
  });
});

/** 棒の位置から 1 日の幅（px）を求める：棒は開始日から終了日（含む）まで。 */
async function dayWidth(
  bar: Locator,
  days: number,
): Promise<{ x: number; y: number; w: number; h: number; day: number }> {
  const box = await bar.boundingBox();
  if (box === null) throw new Error('棒の位置を取れません');
  return { x: box.x, y: box.y, w: box.width, h: box.height, day: box.width / days };
}

test.describe('[TC-213] ガントの操作', () => {
  test('[TC-213] 棒の移動・右端・左端のドラッグで日付が更新され、一覧にも反映される', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('W');
    const p = await makeProject(api, state, `${tag}ガント操作`, ['memberA']);
    const task = await makeTask(api, p.id, {
      name: `${tag}-操作`,
      status: '対応中',
      plannedStartDate: jst(-1),
      plannedEndDate: jst(6),
    });
    await page.goto(`/gantt?project=${p.id}`);
    const bar = barOf(page, `${tag}-操作`);
    await expect(bar).toBeVisible();
    const days = 8; // -1 〜 +6（含む）
    const m0 = await dayWidth(bar, days);
    const cy = m0.y + m0.h / 2;

    // 移動：中央をつかんで 2 日右へ → 開始・終了とも +2
    await page.mouse.move(m0.x + m0.w / 2, cy);
    await page.mouse.down();
    await page.mouse.move(m0.x + m0.w / 2 + m0.day, cy, { steps: 8 });
    await page.mouse.move(m0.x + m0.w / 2 + m0.day * 2, cy, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(() => datesOf(task.id), { timeout: 15_000 })
      .toEqual({ ps: jst(1), pe: jst(8) });

    // 右端：3 日伸ばす → 終了だけ +3
    const m1 = await dayWidth(bar, days);
    await page.mouse.move(m1.x + m1.w - 2, cy);
    await page.mouse.down();
    await page.mouse.move(m1.x + m1.w - 2 + m1.day * 1.5, cy, { steps: 8 });
    await page.mouse.move(m1.x + m1.w - 2 + m1.day * 3, cy, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(() => datesOf(task.id), { timeout: 15_000 })
      .toEqual({ ps: jst(1), pe: jst(11) });

    // 左端：2 日縮める → 開始だけ +2
    const m2 = await dayWidth(bar, 11);
    await page.mouse.move(m2.x + 2, cy);
    await page.mouse.down();
    await page.mouse.move(m2.x + 2 + m2.day, cy, { steps: 8 });
    await page.mouse.move(m2.x + 2 + m2.day * 2, cy, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(() => datesOf(task.id), { timeout: 15_000 })
      .toEqual({ ps: jst(3), pe: jst(11) });

    // 一覧にも反映（予定納期・予定開始日）
    const after = await datesOf(task.id);
    await page.goto(`/tasks?project=${p.id}`);
    const row = listRow(page, `${tag}-操作`);
    await expect(row).toContainText(after.pe?.replace(/-/g, '/') ?? '');
    await expect(row).toContainText(after.ps?.replace(/-/g, '/') ?? '');
  });

  test('[TC-213] 開始が終了を越える操作は自動で補正される（設計 7.8）', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('W');
    const p = await makeProject(api, state, `${tag}ガント補正`, ['memberA']);
    const task = await makeTask(api, p.id, {
      name: `${tag}-補正`,
      status: '対応中',
      plannedStartDate: jst(0),
      plannedEndDate: jst(2),
    });
    await page.goto(`/gantt?project=${p.id}`);
    const bar = barOf(page, `${tag}-補正`);
    await expect(bar).toBeVisible();
    // キーボード：開始日（Ctrl+→）を終了日より後ろまで進める → 補正の通知
    await bar.focus();
    await page.keyboard.press('Space');
    for (let i = 0; i < 6; i++) await page.keyboard.press('Control+ArrowRight');
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /合わせました/ })
        .first(),
    ).toBeVisible();
    await page.keyboard.press('Enter');
    await expect
      .poll(
        async () => {
          const d = await datesOf(task.id);
          return d.ps !== null && d.pe !== null && d.ps <= d.pe && d.ps !== jst(0);
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // ドラッグ：（幅のある別の棒で）左端を右へ大きく引いて終了を越える → 開始 ≤ 終了のまま保存される
    const task2 = await makeTask(api, p.id, {
      name: `${tag}-補正ドラッグ`,
      status: '対応中',
      plannedStartDate: jst(0),
      plannedEndDate: jst(8),
    });
    await page.goto(`/gantt?project=${p.id}`);
    const bar2 = barOf(page, `${tag}-補正ドラッグ`);
    await expect(bar2).toBeVisible();
    const d1 = await datesOf(task2.id);
    const m = await dayWidth(bar2, 9);
    const cy = m.y + m.h / 2;
    await page.mouse.move(m.x + 2, cy);
    await page.mouse.down();
    await page.mouse.move(m.x + 2 + m.day * 5, cy, { steps: 12 });
    await page.mouse.move(m.x + 2 + m.day * 12, cy, { steps: 12 });
    await page.mouse.up();
    // ドラッグが効いたこと（開始日が動いた）・開始 ≤ 終了・補正の通知を、状態を待って確かめる
    await expect
      .poll(
        async () => {
          const d = await datesOf(task2.id);
          return d.ps !== null && d.pe !== null && d.ps > (d1.ps ?? '') && d.ps <= d.pe;
        },
        { timeout: 15_000, message: 'ドラッグで開始日が動き、開始 ≤ 終了で保存される' },
      )
      .toBe(true);
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /合わせました/ })
        .first(),
    ).toBeVisible();
  });
});

test.describe('[TC-214] 期限の強調', () => {
  test('[TC-214] 昨日・今日・N日後・N+1日後（N=3）が、一覧・かんばん・ガントで仕様どおりに強調される', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('U');
    const p = await makeProject(api, state, `${tag}期限`, ['memberA']);
    const defs = [
      { key: 'y', name: `${tag}-昨日`, end: jst(-1), kind: 'overdue', text: t.due.overdue(1) },
      { key: 't', name: `${tag}-今日`, end: jst(0), kind: 'soon', text: t.due.soon(0) },
      { key: 'n', name: `${tag}-3日後`, end: jst(3), kind: 'soon', text: t.due.soon(3) },
      { key: 'n1', name: `${tag}-4日後`, end: jst(4), kind: 'none', text: '' },
    ];
    const ids: Record<string, string> = {};
    for (const d of defs) {
      ids[d.key] = (
        await makeTask(api, p.id, {
          name: d.name,
          status: '対応中',
          plannedStartDate: jst(-5),
          plannedEndDate: d.end,
        })
      ).id;
    }
    // 完了扱いは強調しない
    await makeTask(api, p.id, {
      name: `${tag}-完了済`,
      status: '完了',
      plannedStartDate: jst(-9),
      plannedEndDate: jst(-5),
    });

    // 一覧
    await page.goto(`/tasks?project=${p.id}`);
    for (const d of defs) {
      const row = listRow(page, d.name);
      await expect(row).toBeVisible();
      if (d.kind === 'none') await expect(row).not.toContainText(/期限切れ|期限間近/);
      else await expect(row).toContainText(d.text);
    }
    await expect(listRow(page, `${tag}-完了済`)).not.toContainText(/期限切れ|期限間近/);

    // かんばん
    await page.goto(`/kanban?project=${p.id}`);
    for (const d of defs) {
      const card = page.locator(`li[data-card-id="${ids[d.key]}"]`);
      await expect(card).toBeVisible();
      if (d.kind === 'none') await expect(card).not.toContainText(/期限切れ|期限間近/);
      else await expect(card).toContainText(d.text);
    }

    // ガント
    await page.goto(`/gantt?project=${p.id}`);
    for (const d of defs) {
      const bar = barOf(page, d.name);
      await expect(bar).toBeVisible();
      if (d.kind === 'none') {
        await expect(bar).not.toHaveClass(/overdue|soon/);
        await expect(bar).not.toHaveAttribute('aria-label', /期限切れ|期限間近/);
      } else {
        await expect(bar).toHaveClass(new RegExp(d.kind));
        await expect(bar).toHaveAttribute(
          'aria-label',
          new RegExp(d.kind === 'overdue' ? '期限切れ' : '期限間近'),
        );
      }
    }
    await expect(barOf(page, `${tag}-完了済`)).not.toHaveClass(/overdue|soon/);
  });
});
