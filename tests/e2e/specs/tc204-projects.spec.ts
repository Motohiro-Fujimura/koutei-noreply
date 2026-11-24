/**
 * TC-204 プロジェクト・工程・区分（REQ-007・008・009・013・020）。
 * プロジェクトの作成・編集・メンバー追加除外・工程の登録・編集・削除・区分の選択肢の管理・アーカイブ → 一覧から消える → 復元。
 * 期待：区分は選択肢からのみ。アーカイブ中は読み取り専用。3階層目は作れない。
 */
import { apiOf } from '../support/api.js';
import { makeProject, makeTask, uniq } from '../support/data.js';
import { messages } from '../support/messages.js';
import { heading1 } from '../support/ui.js';
import { expect, test } from '../fixtures/index.js';

const p = messages.projects;
const d = p.detail;

test.describe('[TC-204] プロジェクト・工程・区分', () => {
  test('[TC-204] 区分の選択肢の管理 → プロジェクトの作成・編集（区分は選択肢からのみ）', async ({
    page,
    loginAs,
  }) => {
    const cat = uniq('E2E区分');
    const name = uniq('E2E新規PJ');
    await loginAs(page, 'admin');

    // 区分を追加する（SCR-15 の「区分」）
    await page.goto('/admin/settings');
    await page.getByRole('tab', { name: messages.settings.tabs.categories }).click();
    await page.getByRole('button', { name: messages.settings.categories.add }).click();
    await page
      .getByRole('textbox', { name: /^区分\d+の名前$/ })
      .last()
      .fill(cat);
    await page.getByRole('button', { name: messages.settings.common.save, exact: true }).click();
    await expect(page.getByText(messages.settings.common.saved)).toBeVisible();

    // プロジェクトを作成：区分は選択肢（NativeSelect）。自由入力の欄はない
    await page.goto('/projects/new');
    await page.getByLabel(`${d.form.name}${messages.common.requiredMark}`).fill(name);
    const category = page.getByLabel(`${d.form.category}${messages.common.requiredMark}`);
    expect(await category.evaluate((el) => el.tagName)).toBe('SELECT');
    await expect(category.locator('option', { hasText: cat })).toHaveCount(1);
    await category.selectOption({ label: cat });
    await page.getByLabel(d.form.startDate).fill('2026-04-01');
    await page.getByLabel(d.form.endDate).fill('2026-03-01'); // 開始日 > 終了日
    await page.getByRole('button', { name: d.form.saveCreate, exact: true }).click();
    await expect(page.getByText(d.error.dateOrder).first()).toBeVisible();
    await page.getByLabel(d.form.endDate).fill('2026-09-30');
    await page.getByRole('button', { name: d.form.saveCreate, exact: true }).click();
    await expect(heading1(page, name)).toBeVisible();

    // 編集：説明を足して保存。変更なしの保存は案内される
    await page.getByLabel(d.form.description).fill('E2E の説明');
    await page.getByRole('button', { name: d.form.save, exact: true }).click();
    await expect(page.getByText(d.form.saved).first()).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(d.form.description)).toHaveValue('E2E の説明');
    await expect(category).toHaveValue(/.+/);

    // 同じ名前は作れない
    await page.goto('/projects/new');
    await page.getByLabel(`${d.form.name}${messages.common.requiredMark}`).fill(name);
    await page
      .getByLabel(`${d.form.category}${messages.common.requiredMark}`)
      .selectOption({ label: cat });
    await page.getByRole('button', { name: d.form.saveCreate, exact: true }).click();
    await expect(page.getByText(d.error.nameDuplicate).first()).toBeVisible();

    // 後始末：区分は使用中なので削除できない（案内が出る）ことも確かめる
    await page.goto('/admin/settings');
    await page.getByRole('tab', { name: messages.settings.tabs.categories }).click();
    await expect(page.getByText(messages.settings.categories.projectCount(1)).last()).toBeVisible();
    await expect(
      page.getByRole('button', { name: messages.settings.common.removeLabel(cat) }),
    ).toBeDisabled();
  });

  test('[TC-204] メンバーの追加・除外（除外された人から見えなくなる）', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2Eメンバー試験'), ['memberA']);
    const memberB = state.accounts.memberB.displayName;

    await page.goto(`/projects/${project.id}`);
    await page.getByRole('tab', { name: d.tabs.members('1') }).click();
    await page.getByRole('combobox', { name: d.members.addLabel }).click();
    await page.getByRole('option', { name: memberB }).click();
    await page.getByRole('button', { name: d.members.add, exact: true }).click();
    await expect(page.getByText(d.members.added)).toBeVisible();
    await expect(page.getByRole('table', { name: d.members.tableLabel })).toContainText(memberB);

    // 追加された人から見える
    const { openOther } = await import('../support/flows.js');
    const b = await openOther(browser, baseURL);
    await loginAs(b.page, 'memberB', { reuse: false });
    await b.page.goto('/projects');
    await expect(b.page.getByRole('link', { name: project.name })).toBeVisible();

    // 除外 → 確認 → 見えなくなる（直接の URL は見つからない）
    await page.getByRole('button', { name: d.members.removeLabel(memberB) }).click();
    await page.getByRole('button', { name: d.members.confirmRun, exact: true }).click();
    await expect(page.getByText(d.members.removed)).toBeVisible();
    await b.page.goto('/projects');
    await expect(b.page.getByRole('link', { name: project.name })).toHaveCount(0);
    await b.page.goto(`/projects/${project.id}`);
    await expect(heading1(b.page, messages.error.notFound.title)).toBeVisible();
    await b.context.close();
  });

  test('[TC-204] 工程の登録・名前の変更・並べ替え・削除（3階層目は作れない）', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2E工程試験'), ['memberA']);
    const pr = d.processes;
    await page.goto(`/projects/${project.id}`);
    await page.getByRole('tab', { name: d.tabs.processes('0') }).click();

    for (const n of ['設計X', '製造X']) {
      await page.getByRole('button', { name: pr.add }).click();
      await page.getByLabel(`${pr.nameLabel}${messages.common.requiredMark}`).fill(n);
      await page.getByRole('button', { name: pr.submitAdd, exact: true }).click();
      await expect(page.getByText(pr.added).last()).toBeVisible();
    }
    const list = page.getByRole('list', { name: pr.tableLabel });
    await expect(list.getByRole('listitem')).toHaveCount(2);

    // 同名は不可
    await page.getByRole('button', { name: pr.add }).click();
    await page.getByLabel(`${pr.nameLabel}${messages.common.requiredMark}`).fill('設計X');
    await page.getByRole('button', { name: pr.submitAdd, exact: true }).click();
    await expect(page.getByText(pr.nameDuplicate)).toBeVisible();
    await page.getByRole('button', { name: messages.common.cancel, exact: true }).click();
    await page
      .getByRole('alertdialog', { name: messages.common.discard.title })
      .getByRole('button', { name: messages.common.discard.run, exact: true })
      .click();

    // 名前の変更
    await page.getByRole('button', { name: pr.renameLabel('製造X') }).click();
    const nameBox = page.getByLabel(`${pr.nameLabel}${messages.common.requiredMark}`);
    await nameBox.fill('製造Y');
    await page.getByRole('button', { name: pr.submitRename, exact: true }).click();
    await expect(list).toContainText('製造Y');

    // 並べ替え（↓で設計を後ろへ）
    await page.getByRole('button', { name: pr.downLabel('設計X') }).click();
    await expect(list.getByRole('listitem').first()).toContainText('製造Y');

    // タスクのある工程を削除 → 「工程なし」に移して削除
    const procs = await api.ok<{ items: { id: string; name: string }[] }>(
      'GET',
      `/projects/${project.id}/processes`,
    );
    const design = procs.items.find((x) => x.name === '設計X');
    if (design === undefined) throw new Error('工程がありません');
    await makeTask(api, project.id, { name: '工程付きタスク', processId: design.id });
    await page.reload();
    await page.getByRole('tab', { name: d.tabs.processes('2') }).click();
    await page.getByRole('button', { name: pr.removeLabel('設計X') }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: pr.confirmRun, exact: true })
      .click();
    await expect(page.getByText(pr.hasTasks('設計X', 1))).toBeVisible();
    await page.getByRole('button', { name: pr.moveRun, exact: true }).click();
    await expect(page.getByText(pr.removed)).toBeVisible();
    await expect(list.getByRole('listitem')).toHaveCount(1);

    // 工程の下に工程は作れない：画面に子の追加はなく、API も親を指す項目を受け付けない
    await expect(page.getByRole('button', { name: /子|サブ|配下/ })).toHaveCount(0);
    const nested = await api.call('POST', `/projects/${project.id}/processes`, {
      name: '孫',
      parentId: design.id,
    });
    expect(nested.status).toBe(400);
  });

  test('[TC-204] アーカイブ：一覧から消える・読み取り専用・復元', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2Eアーカイブ'), ['memberA']);
    const task = await makeTask(api, project.id, { name: 'アーカイブ前のタスク' });

    await page.goto(`/projects/${project.id}`);
    await page.locator('#main').getByRole('button', { name: d.archive, exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: d.archiveRun, exact: true })
      .click();
    await expect(page.getByText(d.archivedDone)).toBeVisible();
    await expect(page.getByText(d.archivedBanner)).toBeVisible();

    // 通常の一覧から消え、「アーカイブを含む」で出る
    await page.goto('/projects');
    await expect(page.getByRole('link', { name: project.name })).toHaveCount(0);
    const incl = page.getByLabel(p.list.includeArchived);
    await incl.click();
    await expect(incl).toBeChecked();
    await expect(page.getByRole('link', { name: project.name })).toBeVisible();

    // 読み取り専用：タスクは保存・削除できず、API も受け付けない
    await page.goto(`/tasks/${task.id}`);
    await expect(page.getByText(messages.tasks.detail.archivedBand)).toBeVisible();
    await expect(
      page.getByRole('button', { name: messages.tasks.detail.save, exact: true }),
    ).toHaveCount(0);
    const blocked = await api.call('PATCH', `/tasks/${task.id}`, {
      version: task.version,
      name: '変更',
    });
    expect(blocked.status).toBe(409);

    // 復元 → 編集できる
    await page.goto(`/projects/${project.id}`);
    await page.getByRole('button', { name: d.restore, exact: true }).click();
    await expect(page.getByText(d.restored)).toBeVisible();
    await page.goto('/projects');
    await expect(page.getByRole('link', { name: project.name })).toBeVisible();
    await page.goto(`/tasks/${task.id}`);
    await expect(
      page.getByRole('button', { name: messages.tasks.detail.save, exact: true }),
    ).toBeVisible();
  });
});
