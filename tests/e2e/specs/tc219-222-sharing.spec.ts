/**
 * TC-219 データの共有（REQ-053）
 * TC-220 競合検知・編集画面（REQ-054）
 * TC-221 競合検知・ドラッグ（REQ-055）。ガントはキーボード編集（BUG-001 の修正後の動き）で同じ競合を起こす
 * TC-222 他者の変更の反映（REQ-056）。実時間で測る（60秒以内）
 */
import type { Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { jst, makeProject, makeTask, statusId, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { openOther } from '../support/flows.js';
import { messages } from '../support/messages.js';
import { fillTaskForm, listRow, saveTaskForm } from '../support/ui.js';
import { expect, test } from '../fixtures/index.js';

const t = messages.tasks;
const dt = t.detail;

async function dbTask(id: string): Promise<{
  name: string;
  status: string;
  progress: number;
  ps: string | null;
  pe: string | null;
}> {
  const r = (
    await sql(
      `SELECT t.name, t.progress, s.name AS status, to_char(planned_start_date,'YYYY-MM-DD') AS ps, to_char(planned_end_date,'YYYY-MM-DD') AS pe
         FROM tasks t JOIN statuses s ON s.id = t.status_id WHERE t.id = $1`,
      [id],
    )
  )[0];
  return {
    name: String(r?.['name']),
    status: String(r?.['status']),
    progress: Number(r?.['progress']),
    ps: (r?.['ps'] as string | null) ?? null,
    pe: (r?.['pe'] as string | null) ?? null,
  };
}

test.describe('[TC-219] データの共有', () => {
  test('[TC-219] 別のブラウザ（別プロファイル）・別端末（スマートフォンの画面幅）で同じ内容を見る', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'memberA');
    const admin = await openOther(browser, baseURL);
    await loginAs(admin.page, 'admin', { reuse: false });
    const api = apiOf(admin.page);
    const tag = uniq('S');
    const p = await makeProject(api, state, `${tag}共有PJ`, ['memberA', 'memberB']);
    await makeTask(api, p.id, {
      name: `${tag}-共有1`,
      status: '対応中',
      plannedEndDate: jst(5),
      progress: 20,
    });

    // 担当者が画面で編集して保存 → 別のブラウザ（管理者）で同じ値
    await page.goto(`/tasks?project=${p.id}`);
    await page.getByRole('link', { name: t.list.open(`${tag}-共有1`) }).click();
    await fillTaskForm(page, { name: `${tag}-共有改`, progress: '35', memo: '共有のメモ' });
    await saveTaskForm(page);
    await expect(page.getByText(dt.saved)).toBeVisible();

    await admin.page.goto(`/tasks?project=${p.id}`);
    const row = listRow(admin.page, `${tag}-共有改`);
    await expect(row).toBeVisible();
    await expect(row).toContainText('35%');
    await admin.page.goto(`/kanban?project=${p.id}`);
    await expect(admin.page.getByText(`${tag}-共有改`).first()).toBeVisible();

    // 別端末（スマートフォンの画面幅・別のコンテキスト）でも同じデータ
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
      ...(baseURL === undefined ? {} : { baseURL }),
    });
    const pp = await phone.newPage();
    await loginAs(pp, 'memberB', { reuse: false });
    await pp.goto(`/tasks?project=${p.id}`);
    await expect(pp.getByText(`${tag}-共有改`).first()).toBeVisible();
    await expect(pp.getByText('対応中').first()).toBeVisible();
    await phone.close();
    await admin.context.close();
  });
});

test.describe('[TC-220] 競合検知（編集画面）', () => {
  test('[TC-220] 先に A が保存 → B の保存は反映されず、A の表示名と更新日時が示される', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const tag = uniq('C');
    const p = await makeProject(apiOf(page), state, `${tag}競合PJ`, ['memberA', 'memberB']);
    const task = await makeTask(apiOf(page), p.id, {
      name: `${tag}-競合`,
      status: '未対応',
      progress: 10,
    });

    const a = await openOther(browser, baseURL);
    await loginAs(a.page, 'memberA', { reuse: false });
    const b = await openOther(browser, baseURL);
    await loginAs(b.page, 'memberB', { reuse: false });
    // B の自動の更新確認（20秒ごと）で先に気づかれないよう、B の同期は止めておく（保存時の 409 を確かめる）
    await b.page.route('**/api/v1/sync**', (r) => r.abort());
    await a.page.goto(`/tasks/${task.id}`);
    await b.page.goto(`/tasks/${task.id}`);
    await expect(b.page.getByLabel(`${dt.label.name}${messages.common.requiredMark}`)).toHaveValue(
      `${tag}-競合`,
    );
    await expect(a.page.getByLabel(`${dt.label.name}${messages.common.requiredMark}`)).toHaveValue(
      `${tag}-競合`,
    );

    // A が先に保存
    await fillTaskForm(a.page, { progress: '60' });
    await saveTaskForm(a.page);
    await expect(a.page.getByText(dt.saved)).toBeVisible();
    // B が古い内容のまま保存
    await fillTaskForm(b.page, { progress: '90', memo: 'B のメモ' });
    await saveTaskForm(b.page);
    const dialog = b.page.getByRole('alertdialog', { name: dt.cmp.title });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(state.accounts.memberA.displayName);
    await expect(dialog).toContainText(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/);
    await expect(dialog).toContainText(dt.cmp.notApplied);
    // B の保存は反映されていない（A の値のまま）
    expect(await dbTask(task.id)).toMatchObject({ progress: 60 });
    const memoRow = (await sql(`SELECT memo FROM tasks WHERE id = $1`, [task.id]))[0];
    expect([null, ''].includes(memoRow?.['memo'] as string | null)).toBe(true); // B のメモは入っていない
    // 「閉じる」で入力を残して編集に戻れる
    await dialog.getByRole('button', { name: dt.cmp.keep }).click();
    await expect(b.page.getByLabel(dt.label.memo, { exact: true })).toHaveValue('B のメモ');
    await a.context.close();
    await b.context.close();
  });
});

async function stale(page: Page): Promise<void> {
  await page.route('**/api/v1/sync**', (r) => r.abort());
}

test.describe('[TC-221] 競合検知（ドラッグ・ガント）', () => {
  test('[TC-221] かんばん：A が状態を変更 → B が古い表示のままドラッグ → 競合の通知。データは A の変更のまま', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const tag = uniq('D');
    const p = await makeProject(apiOf(page), state, `${tag}ドラッグ競合`, ['memberA', 'memberB']);
    const task = await makeTask(apiOf(page), p.id, { name: `${tag}-移動`, status: '未対応' });

    const a = await openOther(browser, baseURL);
    await loginAs(a.page, 'memberA', { reuse: false });
    const b = await openOther(browser, baseURL);
    await loginAs(b.page, 'memberB', { reuse: false });
    await stale(b.page);
    await a.page.goto(`/kanban?project=${p.id}`);
    await b.page.goto(`/kanban?project=${p.id}`);
    const cardB = b.page.locator(`li[data-card-id="${task.id}"]`);
    await expect(cardB).toBeVisible();
    await expect(a.page.locator(`li[data-card-id="${task.id}"]`)).toBeVisible();

    // A：▶で「対応中」へ
    await a.page
      .locator(`li[data-card-id="${task.id}"]`)
      .getByRole('button', { name: t.kanban.forward(`${tag}-移動`, '対応中') })
      .click();
    await expect
      .poll(async () => (await dbTask(task.id)).status, { timeout: 15_000 })
      .toBe('対応中');

    // B：古い表示（未対応の列）のカードを「完了」の列へドラッグ
    const target = b.page
      .locator('section.kanban-col')
      .filter({ has: b.page.locator('h2', { hasText: '完了' }) });
    const from = await cardB.boundingBox();
    const to = await target.boundingBox();
    if (from === null || to === null) throw new Error('位置を取れません');
    await b.page.mouse.move(from.x + from.width / 2, from.y + 8);
    await b.page.mouse.down();
    await b.page.mouse.move(from.x + from.width / 2 + 12, from.y + 24, { steps: 6 });
    await b.page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 25 });
    await b.page.mouse.up();

    const dialog = b.page.getByRole('alertdialog', { name: messages.common.conflict.title });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(state.accounts.memberA.displayName);
    await expect(dialog).toContainText(messages.common.conflict.notApplied);
    expect((await dbTask(task.id)).status).toBe('対応中'); // A の変更のまま
    await a.context.close();
    await b.context.close();
  });

  test('[TC-221] ガント：A が日程を変更 → B が古い表示のまま棒を編集 → 競合の通知。データは A の変更のまま', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('G');
    const p = await makeProject(api, state, `${tag}ガント競合`, ['memberA', 'memberB']);
    const task = await makeTask(api, p.id, {
      name: `${tag}-棒`,
      status: '対応中',
      plannedStartDate: jst(-2),
      plannedEndDate: jst(4),
    });

    const b = await openOther(browser, baseURL);
    await loginAs(b.page, 'memberB', { reuse: false });
    await stale(b.page);
    await b.page.goto(`/gantt?project=${p.id}`);
    const bar = b.page.locator(`.wx-bar[aria-label^="${tag}-棒。"]`);
    await expect(bar).toBeVisible();

    // A が先に日程を変える（API。A＝管理者）
    await api.ok('PATCH', `/tasks/${task.id}`, {
      version: task.version,
      plannedStartDate: jst(-1),
      plannedEndDate: jst(6),
    });

    // B（古い版の表示）がキーボードで 2 日ずらして確定
    await bar.focus();
    await b.page.keyboard.press('Space');
    await b.page.keyboard.press('ArrowRight');
    await b.page.keyboard.press('ArrowRight');
    await b.page.keyboard.press('Enter');
    const dialog = b.page.getByRole('alertdialog', { name: messages.common.conflict.title });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(state.accounts.admin.displayName);
    expect(await dbTask(task.id)).toMatchObject({ ps: jst(-1), pe: jst(6) }); // A の変更のまま
    await b.context.close();
  });
});

test.describe('[TC-222] 他者の変更の反映（実時間）', () => {
  test('[TC-222] A の変更が、B の一覧・かんばん・ガントに再読み込みなしで 60 秒以内に反映される', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    test.setTimeout(8 * 60_000);
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('R');
    const p = await makeProject(api, state, `${tag}反映PJ`, ['memberA', 'memberB']);
    const names = { list: `${tag}-一覧`, kanban: `${tag}-かんばん`, gantt: `${tag}-ガント` };
    const tasks = {
      list: await makeTask(api, p.id, {
        name: names.list,
        status: '未対応',
        plannedStartDate: jst(-1),
        plannedEndDate: jst(3),
      }),
      kanban: await makeTask(api, p.id, {
        name: names.kanban,
        status: '未対応',
        plannedStartDate: jst(-1),
        plannedEndDate: jst(3),
      }),
      gantt: await makeTask(api, p.id, {
        name: names.gantt,
        status: '未対応',
        plannedStartDate: jst(-1),
        plannedEndDate: jst(3),
      }),
    };
    const b = await openOther(browser, baseURL);
    await loginAs(b.page, 'memberB', { reuse: false });
    const elapsed: Record<string, number> = {};

    // 一覧：A が状態を変更 → B の一覧が更新される
    await b.page.goto(`/tasks?project=${p.id}`);
    await expect(listRow(b.page, names.list)).toBeVisible();
    let t0 = Date.now();
    await api.ok('PATCH', `/tasks/${tasks.list.id}`, {
      version: tasks.list.version,
      name: `${names.list}改`,
      progress: 45,
    });
    await expect(listRow(b.page, `${names.list}改`)).toContainText('45%', { timeout: 60_000 });
    elapsed['一覧'] = Math.round((Date.now() - t0) / 1000);

    // かんばん：A が状態を変更 → B のカードが「対応中」の列へ移る
    await b.page.goto(`/kanban?project=${p.id}`);
    const inCol = (status: string) =>
      b.page
        .locator('section.kanban-col')
        .filter({ has: b.page.locator('h2', { hasText: status }) })
        .locator(`li[data-card-id="${tasks.kanban.id}"]`);
    await expect(inCol('未対応')).toBeVisible();
    t0 = Date.now();
    await api.ok('POST', `/tasks/${tasks.kanban.id}/move`, {
      version: tasks.kanban.version,
      statusId: await statusId('対応中'),
    });
    await expect(inCol('対応中')).toBeVisible({ timeout: 60_000 });
    elapsed['かんばん'] = Math.round((Date.now() - t0) / 1000);

    // ガント：A が日程を変更 → B の棒のラベルが新しい期間になる
    await b.page.goto(`/gantt?project=${p.id}`);
    const bar = b.page.locator(`.wx-bar[aria-label^="${names.gantt}。"]`);
    await expect(bar).toBeVisible();
    const before = await bar.getAttribute('aria-label');
    t0 = Date.now();
    await api.ok('PATCH', `/tasks/${tasks.gantt.id}`, {
      version: tasks.gantt.version,
      plannedEndDate: jst(8),
    });
    await expect(bar).not.toHaveAttribute('aria-label', before ?? '', { timeout: 60_000 });
    elapsed['ガント'] = Math.round((Date.now() - t0) / 1000);

    for (const [k, v] of Object.entries(elapsed)) {
      test.info().annotations.push({ type: `TC-222 ${k}`, description: `${v} 秒で反映` });
      console.log(`[TC-222] ${k}：${v} 秒で反映`);
      expect(v, `${k} が 60 秒以内`).toBeLessThanOrEqual(60);
    }
    await b.context.close();
  });
});
