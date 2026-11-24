/**
 * TC-238 の下準備（工程F0 で本格化する）：ガントのキーボード編集（RV4-008）。
 * 棒に焦点を置き、Space で編集に入り、← → を続けて押しても編集が取り消されないこと、Enter で確定・Esc で取消を確かめる。
 * 日付は E2E 専用 DB から読み、各テストの最後に元へ戻す（support/db.ts の sql。製品コードは使わない）。
 * 工程F0 では、Tab で抜けた後の保留の解除・Chrome／Edge の両方・スクリーンリーダー向けの通知なども足す。
 *
 * 経緯：2026-11-24 の初回実行で、Space の後の ← → ・Enter・Esc が効かなかった（BUG-001。親の再描画で
 * キーボード編集の仕掛けが付け直され、編集の状態が消えていた）。修正後に test.fail を外した。
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/index.js';
import { sql } from '../support/db.js';

const TASK_NAME = 'E2Eガント通常';

async function plannedDates(taskId: string): Promise<{ start: string; end: string }> {
  const rows = await sql(
    `SELECT to_char(planned_start_date, 'YYYY-MM-DD') AS s, to_char(planned_end_date, 'YYYY-MM-DD') AS e FROM tasks WHERE id = $1`,
    [taskId],
  );
  const r = rows[0];
  if (r === undefined) throw new Error('タスクがありません');
  return { start: String(r['s']), end: String(r['e']) };
}

function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 棒を開いてフォーカスし、通知（role=status）を返す。 */
async function openBar(page: Page, projectId: string) {
  await page.goto(`/gantt?project=${projectId}`);
  const bar = page.locator(`.wx-bar[aria-label^="${TASK_NAME}。"]`);
  await expect(bar).toBeVisible();
  await bar.focus();
  return { bar, status: page.getByRole('status').first() };
}

test.describe('[TC-238] ガントのキーボード編集（下準備）', () => {
  test('Space で編集に入り、← → を続けても取り消されず、Enter で確定する', async ({
    page,
    loginAs,
    state,
  }) => {
    const task = state.ganttTasks.find((t) => t.name === TASK_NAME);
    if (task === undefined) throw new Error('試験データがありません');
    const before = await plannedDates(task.id);
    try {
      await loginAs(page, 'admin');
      const { bar, status } = await openBar(page, state.projects.gantt.id);
      await page.keyboard.press('Space');
      await expect(status).toContainText('編集中');
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
      await expect(bar).toBeFocused();
      // 3日進めた範囲が通知される（開始日 +3 日。表示は MM/DD。設計 7.8.3 の「12/03〜12/07」と同じ0埋め）
      const moved = addDays(before.start, 3);
      const movedMD = `${moved.slice(5, 7)}/${moved.slice(8)}`;
      await expect(status).toContainText(movedMD);
      await page.keyboard.press('Enter');
      // Enter の通知は保存の結果 1 つだけ（マウスのドラッグと同じ「日程を保存しました。…」。案B で「確定しました。」は廃止）
      await expect(status).toContainText(`日程を保存しました。${movedMD}`);
      await expect
        .poll(async () => (await plannedDates(task.id)).start, { timeout: 15_000 })
        .toBe(moved);
      expect((await plannedDates(task.id)).end).toBe(addDays(before.end, 3));
    } finally {
      await sql(`UPDATE tasks SET planned_start_date = $2, planned_end_date = $3 WHERE id = $1`, [
        task.id,
        before.start,
        before.end,
      ]);
    }
  });

  test('Esc で取り消すと日付は変わらず、取り消しが通知される', async ({ page, loginAs, state }) => {
    const task = state.ganttTasks.find((t) => t.name === TASK_NAME);
    if (task === undefined) throw new Error('試験データがありません');
    const before = await plannedDates(task.id);
    try {
      await loginAs(page, 'admin');
      const { bar, status } = await openBar(page, state.projects.gantt.id);
      await page.keyboard.press('Space');
      await expect(status).toContainText('編集中');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      // 途中の通知：2 日戻した範囲（開始日 −2 日。MM/DD）
      const moved = addDays(before.start, -2);
      await expect(status).toContainText(`${moved.slice(5, 7)}/${moved.slice(8)}`);
      await page.keyboard.press('Escape');
      await expect(status).toContainText('取り消しました');
      await expect(bar).toBeFocused();
      // 遅れて保存が出ないこと（少し待って、日付が変わらず保存の通知も出ていない）
      // 遅れて保存が出ないこと（不在）の確認：保存の往復より長く置く
      await page.waitForTimeout(1500);
      await expect(status).not.toContainText('日程を保存しました');
      expect(await plannedDates(task.id)).toEqual(before);
    } finally {
      await sql(`UPDATE tasks SET planned_start_date = $2, planned_end_date = $3 WHERE id = $1`, [
        task.id,
        before.start,
        before.end,
      ]);
    }
  });
});
