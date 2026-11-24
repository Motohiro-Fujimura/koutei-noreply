/**
 * TC-205 設定の変更と即時反映（REQ-016・017・043、NFR-014）。
 * 状態の名称変更・追加・並べ替え・削除・完了扱いの指定（2〜10段階の境界）、期限間近日数を 7 に変更。
 * 期待：全画面に即時反映。境界外は拒否。日数 7 で 7日後が期限間近。
 * 標準の状態（5段階）は壊さない：追加した一時の状態だけを変更・削除する。期限間近日数は終了時に 3 へ戻す。
 */
import type { Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { jst, makeProject, makeTask, uniq } from '../support/data.js';
import { messages } from '../support/messages.js';
import { heading1, listRow } from '../support/ui.js';
import { expect, test } from '../fixtures/index.js';

const s = messages.settings;
const st = s.statuses;

async function saveStatuses(page: Page): Promise<void> {
  await page.getByRole('button', { name: s.common.save, exact: true }).click();
  await page.getByRole('button', { name: st.confirmRun, exact: true }).click();
  await expect(page.getByText(s.common.saved)).toBeVisible();
}

test.describe('[TC-205] 設定の変更と即時反映', () => {
  test('[TC-205] 状態：追加・名称変更・完了扱い・並べ替え・削除と、2〜10段階の境界', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(240_000);
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const a = uniq('E2E状A');
    const b = `${a}改`;
    await page.goto('/admin/settings');
    await expect(heading1(page, s.title)).toBeVisible();
    const rows = page.getByRole('list', { name: st.listLabel }).getByRole('listitem');
    await expect(rows).toHaveCount(5);
    try {
      // 追加（6段階）→ 全画面（かんばんの列・タスクのフォーム）に反映
      await page.getByRole('button', { name: st.add }).click();
      await page.getByRole('textbox', { name: st.nameLabel(6) }).fill(a);
      await saveStatuses(page);
      await page.goto(`/kanban?project=${state.projects.main.id}`);
      await expect(page.getByRole('heading', { name: new RegExp(a) }).first()).toBeVisible();

      // 名称変更＋完了扱いの指定 → 確認の要約に件数が出る
      await page.goto('/admin/settings');
      const box = page.getByRole('textbox', { name: st.nameLabel(6) });
      await expect(box).toHaveValue(a);
      await box.fill(b);
      const done = page.getByRole('checkbox', { name: st.doneLabel(b) });
      await done.click();
      await expect(done).toBeChecked();
      await page.getByRole('button', { name: s.common.save, exact: true }).click();
      await expect(
        page.getByText(
          st.confirmBody(st.summary.join([st.summary.renamed(1), st.summary.doneChanged(1)])),
        ),
      ).toBeVisible();
      await page.getByRole('button', { name: st.confirmRun, exact: true }).click();
      await expect(page.getByText(s.common.saved)).toBeVisible();
      // タスクのフォームの状態の選択肢に「✓ 名前」で出る
      await page.goto('/tasks/new');
      await expect(
        page
          .getByLabel(`${messages.tasks.detail.label.statusId}${messages.common.requiredMark}`)
          .locator('option', { hasText: `✓ ${b}` }),
      ).toHaveCount(1);

      // 並べ替え：一つ上へ（完了の前）→ かんばんの列の並びに反映
      await page.goto('/admin/settings');
      await page.getByRole('button', { name: s.common.upLabel(b) }).click();
      await saveStatuses(page);
      await page.goto(`/kanban?project=${state.projects.main.id}`);
      await expect(page.locator('section.kanban-col').first()).toBeVisible();
      const headings = await page.getByRole('heading', { level: 2 }).allTextContents();
      const order = headings.map((h) => h.trim());
      const ib = order.findIndex((h) => h.includes(b));
      const iDone = order.findIndex((h) => h.includes('完了（'));
      expect(ib).toBeGreaterThanOrEqual(0);
      expect(ib).toBeLessThan(iDone);

      // 境界（上限）：10段階まで。11個目は追加できない
      await page.goto('/admin/settings');
      for (let n = 7; n <= 10; n++) {
        await page.getByRole('button', { name: st.add }).click();
        await page.getByRole('textbox', { name: st.nameLabel(n) }).fill(`${a}-${n}`);
      }
      await expect(rows).toHaveCount(10);
      await expect(page.getByRole('button', { name: st.add })).toBeDisabled();
      await expect(page.getByText(st.addMax)).toBeVisible();
      // 変更を取り消す（元に戻す）
      await page.getByRole('button', { name: s.common.revert, exact: true }).click();
      await page.getByRole('button', { name: messages.common.discard.run, exact: true }).click();
      await expect(rows).toHaveCount(6);

      // 境界外・不正：空の名前・同名・完了扱いが 0 個 → 保存されない
      await page.getByRole('button', { name: st.add }).click();
      await page.getByRole('textbox', { name: st.nameLabel(7) }).fill('');
      await page.getByRole('button', { name: s.common.save, exact: true }).click();
      await expect(page.getByText(st.required).first()).toBeVisible();
      await page.getByRole('textbox', { name: st.nameLabel(7) }).fill('未対応');
      await page.getByRole('button', { name: s.common.save, exact: true }).click();
      await expect(page.getByText(st.duplicate).first()).toBeVisible();
      await page.goto('/admin/settings'); // 未保存の変更を捨てる
      await page.getByRole('checkbox', { name: st.doneLabel('完了') }).uncheck();
      await page.getByRole('checkbox', { name: st.doneLabel(b) }).uncheck();
      await page.getByRole('button', { name: s.common.save, exact: true }).click();
      await expect(page.getByText(st.doneRequired).first()).toBeVisible();

      // 使用中の状態（標準のもの）は削除できない
      await page.goto('/admin/settings');
      await expect(
        page.getByRole('button', { name: s.common.removeLabel('未対応') }),
      ).toBeDisabled();

      // 後始末：追加した状態を削除（元の5段階に戻す）
      await page.getByRole('button', { name: s.common.removeLabel(b) }).click();
      await saveStatuses(page);
      await page.goto('/admin/settings');
      await expect(rows).toHaveCount(5);
      await page.goto(`/kanban?project=${state.projects.main.id}`);
      await expect(page.getByRole('heading', { name: new RegExp(b) })).toHaveCount(0);
    } finally {
      // 失敗しても、追加した一時の状態は残さない（標準の 5 段階へ戻す）
      const cur = await api.ok<{ statuses: { id: string; name: string; version: number }[] }>(
        'GET',
        '/settings',
      );
      for (const x of cur.statuses.filter((y) => y.name.startsWith('E2E状'))) {
        await api.call('DELETE', `/settings/statuses/${x.id}?version=${x.version}`);
      }
    }
  });

  test('[TC-205] 期限間近日数を 7 にすると、7日後が期限間近になり、全画面に反映する', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const project = await makeProject(api, state, uniq('E2E期限設定'), ['memberA']);
    await makeTask(api, project.id, {
      name: 'ちょうど7日後',
      plannedStartDate: jst(0),
      plannedEndDate: jst(7),
    });
    await makeTask(api, project.id, {
      name: '8日後',
      plannedStartDate: jst(0),
      plannedEndDate: jst(8),
    });
    const d = s.dueSoon;
    try {
      // 既定（3日）：7日後はまだ期限間近ではない
      await page.goto(`/tasks?project=${project.id}`);
      await expect(listRow(page, 'ちょうど7日後')).toBeVisible();
      await expect(listRow(page, 'ちょうど7日後').getByText(/期限間近/)).toHaveCount(0);

      // 範囲外（15）は保存されない
      await page.goto('/admin/settings');
      await page.getByRole('tab', { name: s.tabs.dueSoon }).click();
      const days = page.getByLabel(d.label);
      await days.fill('15');
      await page.getByRole('button', { name: s.common.save, exact: true }).click();
      await expect(page.getByText(d.invalid).first()).toBeVisible();
      // 7 に変更
      await days.fill('7');
      await page.getByRole('button', { name: s.common.save, exact: true }).click();
      await expect(page.getByText(s.common.saved)).toBeVisible();

      // 一覧：7日後は期限間近、8日後は違う
      await page.goto(`/tasks?project=${project.id}`);
      await expect(
        listRow(page, 'ちょうど7日後').getByText(messages.tasks.due.soon(7)),
      ).toBeVisible();
      await expect(listRow(page, '8日後').getByText(/期限間近/)).toHaveCount(0);
      // ダッシュボードの見出しも 7日以内
      await page.goto('/');
      await expect(page.getByText(messages.dashboard.soon.title(7))).toBeVisible();
    } finally {
      // 標準（3日）へ戻す
      const cur = await api.ok<{ dueSoonDays: { value: number; version: number } }>(
        'GET',
        '/settings',
      );
      if (cur.dueSoonDays.value !== 3) {
        await api.ok('PATCH', '/settings/due-soon-days', {
          version: cur.dueSoonDays.version,
          value: 3,
        });
      }
    }
  });
});
