/**
 * TC-203 権限（画面経由。REQ-005・009）。
 * 管理者・担当者・閲覧者・非メンバーで同じ画面を開き、メニュー・ボタンの有無、直接 URL、他プロジェクトの URL を試す。
 * 期待：権限表どおり。閲覧者に編集の操作が出ない。非メンバーからはプロジェクトが見えない（404 相当）。
 */
import { taskIdByName } from '../support/data.js';
import { messages } from '../support/messages.js';
import { heading1, mainNav } from '../support/ui.js';
import { expect, test } from '../fixtures/index.js';

const m = messages;

test.describe('[TC-203] 権限（画面経由）', () => {
  test('[TC-203] 管理者：管理メニュー・全プロジェクト・作成・削除が使える', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    await page.goto('/projects');
    await expect(
      mainNav(page).getByRole('button', { name: new RegExp(m.nav.admin) }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: m.projects.list.create })).toBeVisible();
    await expect(page.getByRole('link', { name: 'E2E第二プロジェクト' })).toBeVisible();
    await expect(page.getByRole('link', { name: state.projects.gantt.name })).toBeVisible();
    // 管理画面を開ける
    await page.goto('/admin/users');
    await expect(heading1(page, m.users.title)).toBeVisible();
    await page.goto('/admin/settings');
    await expect(heading1(page, m.settings.title)).toBeVisible();
    // 一覧の新規登録・タスクの削除が出る
    await page.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(page.getByRole('button', { name: m.tasks.list.create }).first()).toBeVisible();
    const id = await taskIdByName('E2E期限切れ', state.projects.main.id);
    await page.goto(`/tasks/${id}`);
    await expect(
      page.getByRole('button', { name: m.tasks.detail.delete, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: m.tasks.detail.save, exact: true }),
    ).toBeVisible();
  });

  test('[TC-203] 担当者：管理メニューなし・管理画面は権限なし・削除なし・参加外の URL は見つからない', async ({
    page,
    loginAs,
    state,
  }) => {
    // 担当者 B は主要プロジェクトだけのメンバー（第二プロジェクトのメンバーではない）
    await loginAs(page, 'memberB');
    await page.goto('/projects');
    await expect(page.getByRole('link', { name: state.projects.main.name })).toBeVisible();
    await expect(page.getByRole('link', { name: state.projects.second.name })).toHaveCount(0);
    await expect(page.getByRole('link', { name: m.projects.list.create })).toHaveCount(0);
    await expect(mainNav(page).getByRole('button', { name: new RegExp(m.nav.admin) })).toHaveCount(
      0,
    );

    // 管理者専用の画面を直接開く → 権限なし
    for (const path of ['/admin/users', '/admin/settings', '/admin/csv-import', '/projects/new']) {
      await page.goto(path);
      await expect(heading1(page, m.error.forbidden.title)).toBeVisible();
    }
    // 変更履歴（SCR-12）は管理者だけ
    await page.goto(`/projects/${state.projects.main.id}/history`);
    await expect(heading1(page, m.error.forbidden.title)).toBeVisible();

    // 自分のプロジェクトのタスクは編集できるが、削除はない
    const own = await taskIdByName('E2E期限切れ', state.projects.main.id);
    await page.goto(`/tasks/${own}`);
    await expect(
      page.getByRole('button', { name: m.tasks.detail.save, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: m.tasks.detail.delete, exact: true }),
    ).toHaveCount(0);

    // メンバーでないプロジェクト・そのタスクの URL → 見つかりません（存在を示さない）
    const other = await taskIdByName('E2E第二タスク', state.projects.second.id);
    await page.goto(`/projects/${state.projects.second.id}`);
    await expect(heading1(page, m.error.notFound.title)).toBeVisible();
    await page.goto(`/tasks/${other}`);
    await expect(heading1(page, m.error.notFound.title)).toBeVisible();
    // 一覧にも出ない
    await page.goto('/tasks');
    await expect(page.getByText('E2E第二タスク')).toHaveCount(0);
  });

  test('[TC-203] 閲覧者：編集の操作が出ない（新規・保存・削除・ドラッグ）', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'viewer');
    await page.goto(`/tasks?project=${state.projects.main.id}`);
    await expect(page.getByRole('table', { name: m.tasks.list.tableLabel })).toBeVisible();
    await expect(page.getByRole('button', { name: m.tasks.list.create })).toHaveCount(0);
    // 状態を変えるボタンも出ない（一覧の状態セル）
    await expect(page.getByRole('button', { name: /の状態を変更/ })).toHaveCount(0);

    const id = await taskIdByName('E2E期限切れ', state.projects.main.id);
    await page.goto(`/tasks/${id}`);
    await expect(page.getByText(m.tasks.detail.readOnlyBand)).toBeVisible();
    await expect(page.getByRole('button', { name: m.tasks.detail.save, exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole('button', { name: m.tasks.detail.delete, exact: true }),
    ).toHaveCount(0);

    // 新規登録の URL を直接開いても保存できない
    await page.goto('/tasks/new');
    await expect(page.getByRole('button', { name: m.tasks.detail.save, exact: true })).toHaveCount(
      0,
    );

    // かんばんの◀▶・追加ボタンが出ない
    await page.goto(`/kanban?project=${state.projects.main.id}`);
    await expect(page.getByRole('button', { name: /へ進める|へ戻す/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /にタスクを追加/ })).toHaveCount(0);

    // 管理画面は権限なし。参加していない第二プロジェクトは見つからない
    await page.goto('/admin/users');
    await expect(heading1(page, m.error.forbidden.title)).toBeVisible();
    await page.goto(`/projects/${state.projects.second.id}`);
    await expect(heading1(page, m.error.notFound.title)).toBeVisible();
  });

  test('[TC-203] 非メンバー：プロジェクトが見えない（一覧は空・URL は見つからない）', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'outsider');
    await page.goto('/projects');
    await expect(page.getByText(m.projects.list.emptyOther)).toBeVisible();
    await page.goto(`/projects/${state.projects.main.id}`);
    await expect(heading1(page, m.error.notFound.title)).toBeVisible();
    const id = await taskIdByName('E2E期限切れ', state.projects.main.id);
    await page.goto(`/tasks/${id}`);
    await expect(heading1(page, m.error.notFound.title)).toBeVisible();
    await page.goto('/tasks');
    await expect(page.getByText(m.tasks.list.empty)).toBeVisible();
    await expect(page.locator('table.task-table tbody tr')).toHaveCount(0);
  });
});
