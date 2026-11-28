/**
 * TC-206 タスクの登録・編集・検査（REQ-010・011・014・015・057）
 * TC-207 削除（REQ-012）
 * TC-208 状態の任意遷移・完了で進捗100（REQ-018・019）
 */
import { apiOf } from '../support/api.js';
import { jst, makeProject, makeTask, taskIdByName, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { messages } from '../support/messages.js';
import { fillTaskForm, listRow, saveTaskForm } from '../support/ui.js';
import { expect, test } from '../fixtures/index.js';

const t = messages.tasks;
const dt = t.detail;

async function taskRow(id: string): Promise<Record<string, unknown>> {
  const rows = await sql(
    `SELECT t.*, to_char(planned_start_date,'YYYY-MM-DD') AS ps, to_char(planned_end_date,'YYYY-MM-DD') AS pe,
            s.name AS status_name FROM tasks t JOIN statuses s ON s.id = t.status_id WHERE t.id = $1`,
    [id],
  );
  const r = rows[0];
  if (r === undefined) throw new Error('タスクがありません');
  return r;
}

test.describe('[TC-206] タスクの登録・編集・検査', () => {
  test('[TC-206] 必須項目だけで登録 → 全項目の編集 → 条件外は保存されない', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(240_000);
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2Eタスク試験'), ['memberA', 'memberB']);
    const procs = await api.ok<{ id: string }>('POST', `/projects/${project.id}/processes`, {
      name: '試験工程',
    });
    expect(procs.id).toBeTruthy();
    const name = uniq('必須だけ');

    // 1 必須項目（タスク名・プロジェクト）だけで登録 → 初期の状態は先頭
    await page.goto('/tasks/new');
    await fillTaskForm(page, { name, project: project.name });
    await saveTaskForm(page);
    await expect(page.getByText(dt.created)).toBeVisible();
    const id = await taskIdByName(name, project.id);
    const first = await taskRow(id);
    expect(first['status_name']).toBe('未対応');
    expect(first['planned_hours']).toBeNull();
    expect(first['progress']).toBe(0);

    // 2 全項目の編集
    await page.goto(`/tasks/${id}`);
    await fillTaskForm(page, {
      name: `${name}改`,
      process: '試験工程',
      status: '対応中',
      plannedStartDate: jst(-2),
      plannedEndDate: jst(5),
      plannedHours: '8',
      actualHours: '9.5',
      plannedAssignee: state.accounts.memberA.displayName,
      actualAssignee: state.accounts.memberB.displayName,
      progress: '55',
      memo: 'E2E のメモ\n2行目',
    });
    await page.getByLabel(dt.label.actualStartAt, { exact: true }).fill(`${jst(-1)}T09:00`);
    await page.getByLabel(dt.label.actualEndAt, { exact: true }).fill(`${jst(0)}T17:30`);
    // 予実差異：9.5 − 8 = +1.50（超過）
    await expect(page.getByText(/予定より超過|\+1\.50/).first()).toBeVisible();
    await saveTaskForm(page);
    await expect(page.getByText(dt.saved)).toBeVisible();
    const after = await taskRow(id);
    expect(after['name']).toBe(`${name}改`);
    expect(after['status_name']).toBe('対応中');
    expect(after['ps']).toBe(jst(-2));
    expect(after['pe']).toBe(jst(5));
    expect(String(after['planned_hours'])).toBe('8.00');
    expect(String(after['actual_hours'])).toBe('9.50');
    expect(after['progress']).toBe(55);
    expect(after['memo']).toBe('E2E のメモ\n2行目');
    await page.goto(`/tasks/${id}`);
    await expect(page.getByLabel(`${dt.label.name}${messages.common.requiredMark}`)).toHaveValue(
      `${name}改`,
    );
    await expect(page.getByLabel(dt.label.memo, { exact: true })).toHaveValue('E2E のメモ\n2行目');

    // 3 条件外の値：保存されずエラー（DB は変わらない）
    const bad: { label: string; values: Parameters<typeof fillTaskForm>[1]; message: string }[] = [
      { label: 'タスク名 101文字', values: { name: 'あ'.repeat(101) }, message: dt.nameLong(101) },
      { label: 'タスク名 空', values: { name: '' }, message: dt.required.name },
      {
        label: '予定終了日 < 予定開始日',
        values: { plannedStartDate: jst(3), plannedEndDate: jst(1) },
        message: dt.dateOrder,
      },
      {
        label: '予定工数 1000',
        values: { plannedHours: '1000' },
        message: dt.hoursRange('予定工数'),
      },
      {
        label: '予定工数 小数3桁',
        values: { plannedHours: '1.234' },
        message: dt.hoursScale('予定工数'),
      },
      { label: '進捗率 101', values: { progress: '101' }, message: dt.progress },
      { label: 'メモ 2001文字', values: { memo: 'あ'.repeat(2001) }, message: dt.memoLong(2001) },
    ];
    for (const b of bad) {
      await page.goto(`/tasks/${id}`);
      await fillTaskForm(page, b.values);
      await saveTaskForm(page);
      await expect(page.getByText(b.message).first(), b.label).toBeVisible();
      expect(await taskRow(id), b.label).toMatchObject({ name: `${name}改`, progress: 55 });
    }
    // 境界：100文字・999.99・進捗100・メモ2000文字は保存できる
    await page.goto(`/tasks/${id}`);
    await fillTaskForm(page, {
      name: 'あ'.repeat(100),
      plannedHours: '999.99',
      progress: '100',
      memo: 'い'.repeat(2000),
    });
    await saveTaskForm(page);
    await expect(page.getByText(dt.saved)).toBeVisible();
  });

  test('[TC-206] 予実差異：+1.50 と −2.50 で文字色が異なり、未入力なら空', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2E予実'), ['memberA']);
    await makeTask(api, project.id, { name: '超過', plannedHours: '8', actualHours: '9.5' });
    await makeTask(api, project.id, { name: '短縮', plannedHours: '8', actualHours: '5.5' });
    await makeTask(api, project.id, { name: '実工数なし', plannedHours: '8' });
    await page.goto(`/tasks?project=${project.id}`);

    const over = listRow(page, '超過').locator('.variance');
    const short = listRow(page, '短縮').locator('.variance');
    const none = listRow(page, '実工数なし').locator('.variance');
    await expect(over).toHaveText(/\+1\.50/);
    await expect(short).toHaveText(/-2\.50|−2\.50/);
    await expect(over).toHaveAttribute('aria-label', t.variance.over('+1.50'));
    await expect(short).toHaveAttribute('aria-label', t.variance.short('-2.50'));
    const colorOf = (l: typeof over) => l.evaluate((el) => getComputedStyle(el).color);
    const [cOver, cShort, cNone] = [await colorOf(over), await colorOf(short), await colorOf(none)];
    expect(cOver).not.toBe(cShort);
    expect(cNone).not.toBe(cOver);
    // 未入力は差異を出さない（空・ダッシュ）
    await expect(none).toHaveAttribute('aria-label', t.variance.none);
    await expect(none).not.toHaveText(/\d/);
  });
});

test.describe('[TC-207] 削除', () => {
  test('[TC-207] 管理者が削除 → 確認で取り消し → 再度削除して同意（全画面から消える）', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2E削除'), ['memberA']);
    const name = uniq('削除対象');
    const task = await makeTask(api, project.id, {
      name,
      plannedStartDate: jst(-1),
      plannedEndDate: jst(2),
    });
    await makeTask(api, project.id, {
      name: '残るタスク',
      plannedStartDate: jst(0),
      plannedEndDate: jst(1),
    });

    await page.goto(`/tasks/${task.id}`);
    await page.getByRole('button', { name: dt.delete, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: dt.deleteTitle });
    await expect(dialog).toContainText(name);
    await dialog.getByRole('button', { name: dt.cancelDelete, exact: true }).click();
    await expect(dialog).toBeHidden();
    // 取り消し：残っている
    await page.goto(`/tasks?project=${project.id}`);
    await expect(listRow(page, name)).toBeVisible();

    // 同意：消える
    await page.goto(`/tasks/${task.id}`);
    await page.getByRole('button', { name: dt.delete, exact: true }).click();
    await page
      .getByRole('alertdialog', { name: dt.deleteTitle })
      .getByRole('button', { name: dt.deleteRun, exact: true })
      .click();
    await expect(page.getByText(dt.deleted)).toBeVisible();
    await page.goto(`/tasks?project=${project.id}`);
    await expect(listRow(page, '残るタスク')).toBeVisible();
    await expect(page.getByText(name)).toHaveCount(0);
    await page.goto(`/kanban?project=${project.id}`);
    await expect(page.getByText('残るタスク').first()).toBeVisible();
    await expect(page.getByText(name)).toHaveCount(0);
    await page.goto(`/gantt?project=${project.id}`);
    await expect(page.getByText('残るタスク').first()).toBeVisible();
    await expect(page.getByText(name)).toHaveCount(0);
    // 直接の URL は見つからない。変更履歴には残る（管理者）
    await page.goto(`/tasks/${task.id}`);
    await expect(
      page.getByRole('heading', { level: 1, name: messages.error.notFound.title }),
    ).toBeVisible();
    await page.goto(`/projects/${project.id}/history`);
    await expect(page.getByText(name).first()).toBeVisible();
  });

  test('[TC-207] 右の枠（Drawer）の上の削除の確認を Esc で取り消す：枠は残り、削除は送られず、2 回目の Esc で枠が閉じる（設計 5.12.2 受入条件 9）', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2EDrawerEsc'), ['memberA']);
    const name = uniq('Esc対象');
    const task = await makeTask(api, project.id, {
      name,
      plannedStartDate: jst(-1),
      plannedEndDate: jst(2),
    });
    const deletes: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'DELETE') deletes.push(r.url());
    });

    // 一覧から開く（PC では右の枠。URL は /tasks/:id）
    await page.goto(`/tasks?project=${project.id}`);
    await listRow(page, name).getByText(name).first().click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`));
    const drawer = page.getByRole('dialog').first();
    await expect(drawer).toBeVisible();
    const deleteBtn = page.getByRole('button', { name: dt.delete, exact: true });
    await deleteBtn.click();
    const confirm = page.getByRole('alertdialog', { name: dt.deleteTitle });
    await expect(confirm).toBeVisible();

    // 1 回目の Esc：確認だけ閉じる。枠は残り、URL も変わらず、削除は送られない
    await page.keyboard.press('Escape');
    await expect(confirm).toBeHidden();
    await page.waitForTimeout(800); // 一瞬あとに枠が閉じる誤りも見逃さない
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`));
    await expect(deleteBtn).toBeVisible();
    expect(deletes).toEqual([]);
    expect((await sql('SELECT 1 FROM tasks WHERE id = $1', [task.id])).length).toBe(1);

    // 2 回目の Esc：枠が閉じて一覧へ戻る。削除は送られていない
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(page).not.toHaveURL(new RegExp(`/tasks/${task.id}`));
    expect(deletes).toEqual([]);
    expect((await sql('SELECT 1 FROM tasks WHERE id = $1', [task.id])).length).toBe(1);
  });

  test('[TC-207] 担当者・閲覧者には削除の操作がない（API も拒否）', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'memberA');
    const api = apiOf(page);
    const id = await taskIdByName('E2E期限切れ', state.projects.main.id);
    await page.goto(`/tasks/${id}`);
    await expect(page.getByRole('button', { name: dt.save, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: dt.delete, exact: true })).toHaveCount(0);
    expect((await api.call('DELETE', `/tasks/${id}?version=1`)).status).toBe(403);
  });
});

test.describe('[TC-208] 状態の任意遷移・完了で進捗100', () => {
  test('[TC-208] 進捗40：未対応 → 完了（進捗100）→ 未対応', async ({ page, loginAs, state }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2E遷移'), ['memberA']);
    const name = uniq('遷移');
    const task = await makeTask(api, project.id, { name, status: '未対応', progress: 40 });

    // 詳細：未対応 → 完了 を直接。完了扱いの案内が出て、保存で進捗が 100 になる
    await page.goto(`/tasks/${task.id}`);
    await fillTaskForm(page, { status: '完了' });
    await expect(page.getByText(dt.doneProgress)).toBeVisible();
    await saveTaskForm(page);
    await expect(page.getByText(dt.saved)).toBeVisible();
    let row = await taskRow(task.id);
    expect(row['status_name']).toBe('完了');
    expect(row['progress']).toBe(100);

    // 一覧：完了 → 未対応 を直接（途中の状態を経ない）
    await page.goto(`/tasks?project=${project.id}`);
    await expect(listRow(page, name)).toContainText('100%');
    await page.getByRole('button', { name: t.list.changeStatus(name, '完了') }).click();
    await page.getByRole('menuitem', { name: /未対応/ }).click();
    await expect(
      page.getByRole('button', { name: t.list.changeStatus(name, '未対応') }),
    ).toBeVisible();
    row = await taskRow(task.id);
    expect(row['status_name']).toBe('未対応');
    // 再読み込みでも維持
    await page.reload();
    await expect(
      page.getByRole('button', { name: t.list.changeStatus(name, '未対応') }),
    ).toBeVisible();

    // 一覧：未対応 → 対応済み → 完了 でも進捗は 100
    await page.getByRole('button', { name: t.list.changeStatus(name, '未対応') }).click();
    await page.getByRole('menuitem', { name: /対応済み/ }).click();
    await expect(
      page.getByRole('button', { name: t.list.changeStatus(name, '対応済み') }),
    ).toBeVisible();
    await page.getByRole('button', { name: t.list.changeStatus(name, '対応済み') }).click();
    await page.getByRole('menuitem', { name: /完了/ }).click();
    await expect(
      page.getByRole('button', { name: t.list.changeStatus(name, '完了') }),
    ).toBeVisible();
    row = await taskRow(task.id);
    expect(row['progress']).toBe(100);
  });
});
