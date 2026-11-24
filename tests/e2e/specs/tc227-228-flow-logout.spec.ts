/**
 * TC-227 状態更新の手数（REQ-024、NFR-018）：ログイン → 「自分のタスク」→ 状態変更の操作数を数える（3 操作以内）。
 *        初見 5 名の試験は人手のため保留。
 * TC-228 ログアウト後・直接 URL（REQ-002・005）：認証が必要な画面が開かない。キャッシュから秘密が見えない。
 */
import { apiOf } from '../support/api.js';
import { accountId, jst, makeProject, makeTask, taskIdByName, uniq } from '../support/data.js';
import { logout, openOther } from '../support/flows.js';
import { messages } from '../support/messages.js';
import { listRow } from '../support/ui.js';
import { expect, submitLogin, test } from '../fixtures/index.js';

const t = messages.tasks;

test.describe('[TC-227] 状態更新の手数', () => {
  test('[TC-227] ログイン後、自分のタスクの状態を変えるまでの操作が 3 以内（かんばん 2・一覧 3）', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('Q');
    const p = await makeProject(api, state, `${tag}手数PJ`, ['memberA', 'memberB']);
    const a = await accountId(state, 'memberA');
    const b = await accountId(state, 'memberB');
    const mine = await makeTask(api, p.id, {
      name: `${tag}-自分`,
      status: '未対応',
      plannedAssigneeId: a,
      plannedEndDate: jst(5),
    });
    await makeTask(api, p.id, {
      name: `${tag}-他人`,
      status: '未対応',
      plannedAssigneeId: b,
      plannedEndDate: jst(5),
    });
    await makeTask(api, p.id, {
      name: `${tag}-自分2`,
      status: '未対応',
      plannedAssigneeId: a,
      plannedEndDate: jst(6),
    });

    const o = await openOther(browser, baseURL);
    // ログイン（操作の数には含めない）。ログイン後の最初の画面はダッシュボード
    await submitLogin(o.page, state.accounts.memberA.loginId, state.accounts.memberA.password);
    await expect(
      o.page.getByRole('heading', { level: 1, name: messages.dashboard.title }),
    ).toBeVisible();

    // かんばん経路：「自分のタスク」（1）→ カードの ▶（2）
    let operations = 0;
    await o.page.getByRole('button', { name: messages.context.mine }).click();
    operations++;
    await expect(o.page).toHaveURL(/\/kanban\?.*me=1/);
    const card = o.page.locator(`li[data-card-id="${mine.id}"]`);
    await expect(card).toBeVisible();
    await expect(o.page.locator('li[data-card-id]').filter({ hasText: `${tag}-他人` })).toHaveCount(
      0,
    );
    await card.getByRole('button', { name: t.kanban.forward(`${tag}-自分`, '対応中') }).click();
    operations++;
    await expect(
      o.page
        .locator('section.kanban-col')
        .filter({ has: o.page.locator('h2', { hasText: '対応中' }) })
        .locator(`li[data-card-id="${mine.id}"]`),
    ).toBeVisible();
    expect(operations).toBeLessThanOrEqual(3);
    test.info().annotations.push({ type: 'TC-227 かんばん', description: `${operations} 操作` });

    // 一覧経路：「自分のタスク」（1）→ 状態のボタン（2）→ 状態を選ぶ（3）
    let listOps = 0;
    await o.page.goto(`/tasks?project=${p.id}`);
    await o.page.getByRole('button', { name: messages.context.mine }).click();
    listOps++;
    await expect(listRow(o.page, `${tag}-自分2`)).toBeVisible();
    await expect(listRow(o.page, `${tag}-他人`)).toHaveCount(0);
    await o.page
      .getByRole('button', { name: t.list.changeStatus(`${tag}-自分2`, '未対応') })
      .click();
    listOps++;
    await o.page.getByRole('menuitem', { name: /対応中/ }).click();
    listOps++;
    await expect(
      o.page.getByRole('button', { name: t.list.changeStatus(`${tag}-自分2`, '対応中') }),
    ).toBeVisible();
    expect(listOps).toBeLessThanOrEqual(3);
    test.info().annotations.push({ type: 'TC-227 一覧', description: `${listOps} 操作` });
    await o.context.close();
  });
});

test.describe('[TC-228] ログアウト後・直接 URL', () => {
  test('[TC-228] ログアウト後、戻る・保存済みの URL・別タブから認証が必要な画面が開かず、秘密が見えない', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'memberA', { reuse: false });
    const taskName = 'E2E期限今日';
    const taskId = await taskIdByName(taskName, state.projects.main.id);
    const detailUrl = `/tasks/${taskId}`;
    const nameLabel = `${t.detail.label.name}${messages.common.requiredMark}`;

    await page.goto(detailUrl);
    await expect(page.getByLabel(nameLabel)).toHaveValue(taskName);
    // 別タブ（同じブラウザ）で一覧を開いておく
    const tab2 = await page.context().newPage();
    await tab2.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(listRow(tab2, taskName)).toBeVisible();

    // キャッシュの禁止：認証が必要な API の応答は保存させない（Cache-Control: no-store）
    const res = await page.request.get(`/api/v1/tasks/${taskId}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control'] ?? '').toMatch(/no-store/);

    // ログアウト
    await logout(page);
    await expect(page.getByText(messages.auth.notice.loggedOut)).toBeVisible();

    // 戻るボタン：タスクの内容は出ず、ログイン画面になる
    await page.goBack();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText(taskName)).toHaveCount(0);
    await expect(page.getByLabel(nameLabel)).toHaveCount(0);

    // 保存済みの URL を開く：ログイン画面（戻り先つき）
    await page.goto(detailUrl);
    await expect(page).toHaveURL(/\/login\?returnTo=/);
    await expect(page.getByText(taskName)).toHaveCount(0);
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/login/);

    // 別タブ：再読み込みでも内容は出ず、ログイン画面へ
    await tab2.reload();
    await expect(tab2).toHaveURL(/\/login/);
    await expect(tab2.getByText(taskName)).toHaveCount(0);

    // API は 401（Cookie が無効）
    for (const path of [`/api/v1/tasks/${taskId}`, '/api/v1/projects', '/api/v1/tasks']) {
      expect((await page.context().request.get(path)).status(), path).toBe(401);
    }
    await tab2.close();
  });
});
