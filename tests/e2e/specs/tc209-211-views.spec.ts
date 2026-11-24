/**
 * TC-209 一覧（REQ-021〜025）
 * TC-210 かんばんの表示（REQ-026・030・033・034）
 * TC-211 かんばんの操作（REQ-027・028・029・031・032）
 * 各 TC は自分のプロジェクトを作る（標準データを壊さない）。
 */
import type { Locator, Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { accountId, jst, makeProject, makeTask, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { openOther } from '../support/flows.js';
import { messages } from '../support/messages.js';
import { listRow } from '../support/ui.js';
import { expect, test } from '../fixtures/index.js';

const t = messages.tasks;

async function pickProjects(page: Page, names: string[]): Promise<void> {
  await page.getByRole('button', { name: /^プロジェクト：/ }).click();
  const pop = page.getByRole('dialog');
  for (const n of names) {
    await pop.getByRole('checkbox', { name: n }).click();
    await expect(pop.getByRole('checkbox', { name: n })).toBeChecked();
  }
  await page.keyboard.press('Escape');
}

test.describe('[TC-209] 一覧', () => {
  test('[TC-209] 列・絞り込み・並べ替え・自分のタスク・複数プロジェクト', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('L');
    const p1 = await makeProject(api, state, `${tag}一覧PJ1`, ['memberA', 'memberB']);
    const p2 = await makeProject(api, state, `${tag}一覧PJ2`, ['memberA']);
    const a = await accountId(state, 'memberA');
    const b = await accountId(state, 'memberB');
    await makeTask(api, p1.id, {
      name: `${tag}-A1`,
      status: '未対応',
      plannedAssigneeId: a,
      plannedEndDate: jst(10),
      plannedHours: '4',
    });
    await makeTask(api, p1.id, {
      name: `${tag}-A2`,
      status: '対応中',
      plannedAssigneeId: b,
      plannedEndDate: jst(-1),
      plannedHours: '2',
    });
    await makeTask(api, p1.id, {
      name: `${tag}-A3`,
      status: '完了',
      plannedAssigneeId: a,
      plannedEndDate: jst(2),
    });
    await makeTask(api, p1.id, {
      name: `${tag}-A4`,
      status: '対応中',
      plannedAssigneeId: a,
      plannedEndDate: jst(20),
    });
    await makeTask(api, p2.id, {
      name: `${tag}-B1`,
      status: '未対応',
      plannedAssigneeId: a,
      plannedEndDate: jst(5),
    });

    // 複数プロジェクト：コンテキストバーで 2 つ選ぶ → 5 件、付録 A-2 の列がすべて出る
    await page.goto('/tasks');
    await pickProjects(page, [p1.name, p2.name]);
    await expect(page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(5);
    await expect(page.getByText(t.list.counts(5, 5, false))).toBeVisible();
    for (const col of Object.values(t.list.cols)) {
      const sortable = page.getByRole('button', { name: t.list.sortBy(col), exact: true });
      if ((await sortable.count()) === 0 && col !== t.list.cols.no) {
        throw new Error(`列 ${col} がありません`);
      }
    }
    await expect(page.getByRole('columnheader', { name: t.list.cols.no })).toBeVisible();
    await expect(listRow(page, `${tag}-A1`)).toContainText(p1.name);

    // 絞り込み：予定担当者（A）→ 4 件
    await page.getByRole('combobox', { name: t.filter.plan }).click();
    await page.getByRole('option', { name: state.accounts.memberA.displayName }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(4);
    await expect(listRow(page, `${tag}-A2`)).toHaveCount(0);
    // 状態（対応中）を重ねる → A4 だけ
    await page.getByRole('button', { name: new RegExp(`^${t.filter.status}：`) }).click();
    const doing = page.getByRole('checkbox', { name: /対応中/ });
    await doing.click();
    await expect(doing).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(1);
    await expect(listRow(page, `${tag}-A4`)).toBeVisible();
    // 解除 → 5 件に戻る
    await page.getByRole('button', { name: t.filter.clear }).click();
    await expect(page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(5);
    // 期限：期限切れ → A2 だけ（予定終了日が昨日）
    await page
      .getByLabel(t.filter.due, { exact: true })
      .selectOption({ label: t.filter.dueOptions.overdue });
    await expect(page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(1);
    await expect(listRow(page, `${tag}-A2`)).toBeVisible();
    // 期間指定（今日〜+6日）→ A3 と B1
    await page
      .getByLabel(t.filter.due, { exact: true })
      .selectOption({ label: t.filter.dueOptions.range });
    await page.getByLabel(t.filter.from).fill(jst(0));
    await expect(page).toHaveURL(new RegExp(`due=range(%3A|:)${jst(0)}`)); // 利用者の入力の間隔を置く（開始日が URL に入ってから終了日）
    await page.waitForTimeout(800); // 入力の間隔（開始日の反映が済んでから終了日を入れる）
    await page.getByLabel(t.filter.to).fill(jst(6));
    await expect(page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(2);
    await expect(listRow(page, `${tag}-A3`)).toBeVisible();
    await expect(listRow(page, `${tag}-B1`)).toBeVisible();
    await page.getByRole('button', { name: t.filter.clear }).click();
    await expect(page.getByLabel(t.filter.due, { exact: true })).toHaveValue('');
    await expect(page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(5);

    // 並べ替え：予定納期の昇順 → 降順（aria-sort と行の順）
    const endHeader = page.getByRole('columnheader', { name: new RegExp(t.list.cols.plannedEnd) });
    const order = async () =>
      (
        await page
          .locator('table.task-table tbody tr')
          .filter({ hasText: tag })
          .locator('td.col-name')
          .allTextContents()
      ).map((x) => x.trim().replace(/^.*?(L\w+-\w+).*$/s, '$1'));
    await page.getByRole('button', { name: t.list.sortBy(t.list.cols.plannedEnd) }).click();
    await expect(endHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect
      .poll(order)
      .toEqual([`${tag}-A2`, `${tag}-A3`, `${tag}-B1`, `${tag}-A1`, `${tag}-A4`]);
    await page.getByRole('button', { name: t.list.sortBy(t.list.cols.plannedEnd) }).click();
    await expect(endHeader).toHaveAttribute('aria-sort', 'descending');
    await expect
      .poll(order)
      .toEqual([`${tag}-A4`, `${tag}-A1`, `${tag}-B1`, `${tag}-A3`, `${tag}-A2`]);

    // 自分のタスク：担当者 A がログイン後 1 操作で自分の担当だけになる
    const o = await openOther(browser, baseURL);
    await loginAs(o.page, 'memberA', { reuse: false });
    await o.page.goto(`/tasks?project=${p1.id},${p2.id}`);
    await expect(o.page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(
      5,
    );
    await o.page.getByRole('button', { name: messages.context.mine }).click();
    await expect(o.page.getByRole('button', { name: messages.context.mine })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(o.page.locator('table.task-table tbody tr').filter({ hasText: tag })).toHaveCount(
      4,
    );
    await expect(listRow(o.page, `${tag}-A2`)).toHaveCount(0);
    await o.context.close();
  });
});

/** 状態ごとの列（section[aria-label]）。 */
function column(page: Page, status: string): Locator {
  return page
    .locator('section.kanban-col')
    .filter({ has: page.locator('h2', { hasText: status }) });
}

async function seedKanban(
  page: Page,
  state: Parameters<typeof makeProject>[1],
  tag: string,
): Promise<{ id: string; name: string; ids: Record<string, string> }> {
  const api = apiOf(page);
  const p = await makeProject(api, state, `${tag}かんばんPJ`, ['memberA', 'memberB']);
  const a = await accountId(state, 'memberA');
  const b = await accountId(state, 'memberB');
  const ids: Record<string, string> = {};
  const mk = async (n: string, status: string, who: string | null, end: string | null) => {
    ids[n] = (
      await makeTask(api, p.id, {
        name: `${tag}-${n}`,
        status,
        plannedAssigneeId: who,
        plannedEndDate: end,
        plannedHours: '3',
      })
    ).id;
  };
  await mk('K1', '未対応', a, jst(10));
  await mk('K2', '未対応', b, jst(-1));
  await mk('K3', '未対応', a, jst(1));
  await mk('K4', '対応中', a, jst(0));
  await mk('K5', '完了', b, jst(-3));
  return { ...p, ids };
}

test.describe('[TC-210] かんばんの表示', () => {
  test('[TC-210] 列の並び・件数・カードの項目・背景色・担当者／期限の絞り込み', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const tag = uniq('K');
    const p = await seedKanban(page, state, tag);
    await page.goto(`/kanban?project=${p.id}`);
    await expect(page.locator('section.kanban-col')).toHaveCount(5);

    // 列の並び＝状態の並び順。件数＝カード数
    const names = ['未対応', '対応中', '対応済み', '確認済み', '完了'];
    const labels = await page
      .locator('section.kanban-col')
      .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    expect(labels).toEqual([
      t.kanban.columnLabel('未対応', 3),
      t.kanban.columnLabel('対応中', 1),
      t.kanban.columnLabel('対応済み', 0),
      t.kanban.columnLabel('確認済み', 0),
      t.kanban.columnLabel('完了', 1),
    ]);
    await expect(page.getByText(t.kanban.counts(5, 5))).toBeVisible();
    for (const n of names) {
      const col = column(page, n);
      const heading = (await col.locator('h2').textContent()) ?? '';
      const count = Number(/（(\d+)）/.exec(heading)?.[1]);
      await expect(col.locator('li[data-card-id]')).toHaveCount(count);
    }
    await expect(column(page, '対応済み')).toContainText(t.kanban.columnEmpty);

    // カードの項目（設計：プロジェクト・タスク名・予定終了日・予定工数・担当者・実担当者・実工数・予実差異・進捗）
    const card = page.locator(`li[data-card-id="${p.ids['K1']}"]`);
    await expect(card).toContainText(p.name);
    await expect(card).toContainText(`${tag}-K1`);
    for (const label of [
      'endDate',
      'plannedHours',
      'plannedAssignee',
      'actualAssignee',
      'actualHours',
      'variance',
      'progress',
    ] as const) {
      await expect(card).toContainText(t.kanban.labels[label]);
    }
    await expect(card).toContainText(state.accounts.memberA.displayName);
    // 期限切れ・期限間近の強調（期限切れ K2、間近 K3）
    await expect(page.locator(`li[data-card-id="${p.ids['K2']}"]`)).toContainText(/期限切れ/);
    await expect(page.locator(`li[data-card-id="${p.ids['K3']}"]`)).toContainText(/期限間近/);
    await expect(page.locator(`li[data-card-id="${p.ids['K1']}"]`)).not.toContainText(
      /期限切れ|期限間近/,
    );
    await expect(page.locator(`li[data-card-id="${p.ids['K5']}"]`)).not.toContainText(
      /期限切れ|期限間近/,
    ); // 完了は強調しない

    // 状態ごとに背景色が異なる
    const bg = async (id: string) =>
      page
        .locator(`li[data-card-id="${id}"]`)
        .evaluate((el) => getComputedStyle(el).backgroundColor);
    const colors = new Set([
      await bg(p.ids['K1'] ?? ''),
      await bg(p.ids['K4'] ?? ''),
      await bg(p.ids['K5'] ?? ''),
    ]);
    expect(colors.size).toBe(3);

    // 担当者で絞り込む → カードも件数も変わる
    await page.getByRole('combobox', { name: t.filter.plan }).click();
    await page.getByRole('option', { name: state.accounts.memberB.displayName }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByText(t.kanban.counts(2, 5))).toBeVisible();
    await expect(column(page, '未対応').locator('li[data-card-id]')).toHaveCount(1);
    await expect(column(page, '完了').locator('li[data-card-id]')).toHaveCount(1);
    await expect(column(page, '対応中').locator('li[data-card-id]')).toHaveCount(0);
    // 期限で絞り込む（期限切れ）→ K2 だけ（完了の K5 は完了扱いなので期限切れではない）
    await page.getByRole('button', { name: t.filter.clear }).click();
    await page
      .getByLabel(t.filter.due, { exact: true })
      .selectOption({ label: t.filter.dueOptions.overdue });
    await expect(page.locator('li[data-card-id]')).toHaveCount(1);
    await expect(page.locator(`li[data-card-id="${p.ids['K2']}"]`)).toBeVisible();
    await expect(page.getByText(t.kanban.counts(1, 5))).toBeVisible();
  });
});

async function dragCard(
  page: Page,
  card: Locator,
  target: Locator,
  where: 'center' | 'top' | 'bottom' = 'center',
): Promise<void> {
  const a = await card.boundingBox();
  const b = await target.boundingBox();
  if (a === null || b === null) throw new Error('位置を取れません');
  const x = a.x + a.width / 2;
  await page.mouse.move(x, a.y + 8);
  await page.mouse.down();
  await page.mouse.move(x + 12, a.y + 24, { steps: 6 });
  const ty =
    where === 'top' ? b.y + 4 : where === 'bottom' ? b.y + b.height - 4 : b.y + b.height / 2;
  await page.mouse.move(b.x + b.width / 2, ty, { steps: 25 });
  await page.mouse.up();
}

async function statusOf(id: string): Promise<string> {
  const rows = await sql(
    `SELECT s.name FROM tasks t JOIN statuses s ON s.id = t.status_id WHERE t.id = $1`,
    [id],
  );
  return String(rows[0]?.['name']);
}

async function columnOrder(page: Page, status: string): Promise<string[]> {
  return page.evaluate(
    ([s]) => {
      const col = [...document.querySelectorAll('section.kanban-col')].find((c) =>
        c.querySelector('h2')?.textContent?.includes(s ?? ''),
      );
      return [...(col?.querySelectorAll('li[data-card-id]') ?? [])].map(
        (li) => li.getAttribute('data-card-id') ?? '',
      );
    },
    [status],
  );
}

test.describe('[TC-211] かんばんの操作', () => {
  test('[TC-211] ドラッグで列を移動・◀▶・追加ボタン・詳細へ', async ({ page, loginAs, state }) => {
    await loginAs(page, 'admin');
    const tag = uniq('M');
    const p = await seedKanban(page, state, tag);
    const id = (k: string) => p.ids[k] ?? '';
    await page.goto(`/kanban?project=${p.id}`);
    const card = (k: string) => page.locator(`li[data-card-id="${id(k)}"]`);

    // ドラッグ：未対応 → 対応中 の列へ。ドロップ先の状態へ変わり、再読み込みでも維持
    await dragCard(page, card('K1'), column(page, '対応中'));
    await expect.poll(() => statusOf(id('K1')), { timeout: 15_000 }).toBe('対応中');
    await expect(column(page, '対応中').locator(`li[data-card-id="${id('K1')}"]`)).toBeVisible();
    await page.reload();
    await expect(column(page, '対応中').locator(`li[data-card-id="${id('K1')}"]`)).toBeVisible();

    // ◀▶：先頭の列では ◀ が無効、末尾の列では ▶ が無効。▶で1つ進む
    await expect(
      page.getByRole('button', { name: t.kanban.back(`${tag}-K2`, ''), exact: false }).first(),
    ).toBeDisabled();
    await expect(card('K5').getByRole('button', { name: /へ進める/ })).toBeDisabled();
    await expect(card('K2').getByRole('button', { name: /へ戻す/ })).toBeDisabled();
    await card('K2')
      .getByRole('button', { name: t.kanban.forward(`${tag}-K2`, '対応中') })
      .click();
    await expect.poll(() => statusOf(id('K2')), { timeout: 15_000 }).toBe('対応中');
    await card('K2')
      .getByRole('button', { name: t.kanban.back(`${tag}-K2`, '未対応') })
      .click();
    await expect.poll(() => statusOf(id('K2')), { timeout: 15_000 }).toBe('未対応');

    // 列見出しの追加ボタン：その列の状態が選ばれた登録画面が開く
    await page.getByRole('button', { name: t.kanban.addTo('対応済み') }).click();
    await expect(page.getByRole('heading', { name: messages.tasks.detail.titleNew })).toBeVisible();
    const statusSelect = page.getByLabel(
      `${t.detail.label.statusId}${messages.common.requiredMark}`,
    );
    await expect(statusSelect.locator('option:checked')).toHaveText('対応済み');
    await page.getByRole('button', { name: t.detail.close }).click();

    // カードから詳細（編集）を開く
    await card('K3')
      .getByRole('button', { name: `${messages.tasks.kanban.edit}：${tag}-K3` })
      .click();
    await expect(
      page.getByLabel(`${t.detail.label.name}${messages.common.requiredMark}`),
    ).toHaveValue(`${tag}-K3`);
    await expect(page).toHaveURL(new RegExp(`/tasks/${id('K3')}`));
  });

  test('[TC-211] 列内の並べ替え（ドラッグ・メニュー）と、別ブラウザで同じ並び', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const tag = uniq('N');
    const p = await seedKanban(page, state, tag);
    const id = (k: string) => p.ids[k] ?? '';
    await page.goto(`/kanban?project=${p.id}`);
    const card = (k: string) => page.locator(`li[data-card-id="${id(k)}"]`);
    await expect(page.locator('li[data-card-id]')).toHaveCount(5);
    expect(await columnOrder(page, '未対応')).toEqual([id('K1'), id('K2'), id('K3')]);

    // メニュー：K3 を先頭へ → K3,K1,K2
    await card('K3')
      .getByRole('button', { name: t.kanban.more(`${tag}-K3`) })
      .click();
    await page.getByRole('menuitem', { name: t.kanban.toTop }).click();
    await expect
      .poll(() => columnOrder(page, '未対応'), { timeout: 15_000 })
      .toEqual([id('K3'), id('K1'), id('K2')]);
    // ドラッグ：K3 を K2 の下半分へ → K1,K2,K3
    await dragCard(page, card('K3'), card('K2'), 'bottom');
    await expect
      .poll(() => columnOrder(page, '未対応'), { timeout: 15_000 })
      .toEqual([id('K1'), id('K2'), id('K3')]);
    // メニュー：K1 を 1 つ下へ → K2,K1,K3
    await card('K1')
      .getByRole('button', { name: t.kanban.more(`${tag}-K1`) })
      .click();
    await page.getByRole('menuitem', { name: t.kanban.down }).click();
    await expect
      .poll(() => columnOrder(page, '未対応'), { timeout: 15_000 })
      .toEqual([id('K2'), id('K1'), id('K3')]);

    // 別のブラウザ（別の利用者）でも同じ順。再読み込みでも維持
    const o = await openOther(browser, baseURL);
    await loginAs(o.page, 'memberB', { reuse: false });
    await o.page.goto(`/kanban?project=${p.id}`);
    await expect(o.page.locator('li[data-card-id]').first()).toBeVisible();
    expect(await columnOrder(o.page, '未対応')).toEqual([id('K2'), id('K1'), id('K3')]);
    await page.reload();
    await expect(page.locator('li[data-card-id]').first()).toBeVisible();
    expect(await columnOrder(page, '未対応')).toEqual([id('K2'), id('K1'), id('K3')]);
    await o.context.close();
  });
});
