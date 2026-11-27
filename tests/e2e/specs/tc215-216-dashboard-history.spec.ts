/**
 * TC-215 ダッシュボード（REQ-041・042）
 * TC-216 変更履歴（REQ-044・045・046）。CSV 取り込みの記録は TC-218 のシナリオの最後で確認する。
 */
import { apiOf } from '../support/api.js';
import { accountId, jst, makeProject, makeTask, uniq } from '../support/data.js';
import { openOther } from '../support/flows.js';
import { messages } from '../support/messages.js';
import { expect, test } from '../fixtures/index.js';

const dash = messages.dashboard;
const hist = messages.history;

test.describe('[TC-215] ダッシュボード', () => {
  test('[TC-215] 件数と一覧の行数が一致・進捗率（20 と 60 の平均 40）・状態別件数・一覧からタスクへ', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('D');
    const p = await makeProject(api, state, `${tag}ダッシュPJ`, ['memberA']);
    const a = await accountId(state, 'memberA');
    const over = await makeTask(api, p.id, {
      name: `${tag}-期限切れ`,
      status: '対応中',
      progress: 20,
      plannedEndDate: jst(-1),
      plannedAssigneeId: a,
    });
    await makeTask(api, p.id, {
      name: `${tag}-間近`,
      status: '未対応',
      progress: 60,
      plannedEndDate: jst(1),
      plannedAssigneeId: a,
    });
    // 3 件目は 40（20・60・40 の平均 40）
    await makeTask(api, p.id, {
      name: `${tag}-遠い`,
      status: '未対応',
      progress: 40,
      plannedEndDate: jst(30),
    });

    await page.goto(`/?project=${p.id}`);
    await expect(page.getByRole('heading', { level: 1, name: dash.title })).toBeVisible();
    // タイルの件数 = 一覧の行数
    await expect(page.locator('section.dash-tile-overdue .dash-count')).toHaveText(
      dash.overdue.count(1),
    );
    await expect(page.locator('section.dash-tile-soon .dash-count')).toHaveText(dash.soon.count(1));
    await expect(
      page.getByRole('heading', { level: 2, name: dash.dueList.title(2) }),
    ).toBeVisible();
    const dueRows = page.locator(
      'section[aria-labelledby="dash-due-title"] tbody tr[data-task-id]',
    );
    await expect(dueRows).toHaveCount(2);
    // プロジェクトの進捗率（平均 40）と状態別件数
    const card = page.locator('li.dash-project').filter({ hasText: p.name });
    await expect(card.locator('strong').first()).toHaveText('40%');
    await expect(card).toContainText(dash.projects.taskCount(3));
    await expect(card.getByRole('list', { name: dash.projects.statusLabel })).toContainText(
      '未対応',
    );
    await expect(card.getByRole('list', { name: dash.projects.statusLabel })).toContainText(
      /対応中\s*1/,
    );
    await expect(card.getByRole('list', { name: dash.projects.statusLabel })).toContainText(
      /未対応\s*2/,
    );
    await expect(card.getByRole('list', { name: dash.projects.statusLabel })).toContainText(
      dash.projects.overdue(1),
    );

    // 一覧からタスクへ
    await page.getByRole('link', { name: dash.dueList.open(`${tag}-期限切れ`) }).click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${over.id}`));
    await expect(
      page.getByLabel(`${messages.tasks.detail.label.name}${messages.common.requiredMark}`),
    ).toHaveValue(`${tag}-期限切れ`);
  });
});

test.describe('[TC-216] 変更履歴', () => {
  test('[TC-216] 3回変更したタスクの履歴（登録を含む4件・新しい順）→ 削除後のプロジェクト単位の履歴', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('H');
    const p = await makeProject(api, state, `${tag}履歴PJ`, ['memberA']);
    const t0 = await makeTask(api, p.id, { name: `${tag}-元`, status: '未対応' });
    const t1 = await api.ok<{ version: number }>('PATCH', `/tasks/${t0.id}`, {
      version: t0.version,
      name: `${tag}-改`,
    });
    const t2 = await api.ok<{ version: number }>('PATCH', `/tasks/${t0.id}`, {
      version: t1.version,
      progress: 30,
    });
    const t3 = await api.ok<{ version: number }>('PATCH', `/tasks/${t0.id}`, {
      version: t2.version,
      plannedHours: '5.50',
    });

    await page.goto(`/tasks/${t0.id}`);
    await page.getByRole('tab', { name: hist.tabHistory(4) }).click();
    const table = page.getByRole('table', { name: hist.tableLabel });
    await expect(table).toBeVisible();
    const rows = table.locator('tbody tr');
    await expect(rows).toHaveCount(4);
    // 新しい順：最新（予定工数）が先頭、最後が登録
    await expect(rows.nth(0)).toContainText(hist.field['plannedHours'] ?? '');
    await expect(rows.nth(0)).toContainText('5.50');
    await expect(rows.nth(1)).toContainText(hist.field['progress'] ?? '');
    await expect(rows.nth(1)).toContainText('30');
    await expect(rows.nth(2)).toContainText(hist.field['name'] ?? '');
    await expect(rows.nth(2)).toContainText(`${tag}-元`);
    await expect(rows.nth(2)).toContainText(`${tag}-改`);
    await expect(rows.nth(3)).toContainText(hist.operation['create'] ?? '');
    // 利用者・日時（秒まで）
    for (let i = 0; i < 4; i++) {
      await expect(rows.nth(i)).toContainText(state.accounts.admin.displayName);
      await expect(rows.nth(i)).toContainText(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/);
    }

    // 削除後：タスクの URL は見つからず、プロジェクト単位の履歴（管理者）には「削除済み」で残る
    await api.ok('DELETE', `/tasks/${t0.id}?version=${t3.version}`);
    await page.goto(`/tasks/${t0.id}`);
    await expect(
      page.getByRole('heading', { level: 1, name: messages.error.notFound.title }),
    ).toBeVisible();
    await page.goto(`/projects/${p.id}/history`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      messages.projectHistory.title(p.name),
    );
    await expect(page.getByText(messages.projectHistory.deleted).first()).toBeVisible();
    await expect(page.getByText(`${tag}-改`).first()).toBeVisible();
    await expect(
      page.getByRole('cell', { name: hist.operation['delete'] ?? '', exact: true }).first(),
    ).toBeVisible();
    // 操作の絞り込み：削除だけ
    await page
      .getByLabel(messages.projectHistory.operation, { exact: true })
      .selectOption({ label: hist.operation['delete'] ?? '' });
    await page.getByRole('button', { name: messages.projectHistory.search, exact: true }).click();
    await expect(page.getByRole('table').locator('tbody tr').first()).toContainText(
      hist.operation['delete'] ?? '',
    );

    // 担当者（メンバー）はプロジェクト単位の履歴を見られない
    const o = await openOther(browser, baseURL);
    await loginAs(o.page, 'memberA', { reuse: false });
    const forbidden = await apiOf(o.page).call('GET', `/projects/${p.id}/history`);
    expect(forbidden.status).toBe(403);
    await o.context.close();
  });
});
