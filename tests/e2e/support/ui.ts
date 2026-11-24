/** 画面の部品の見つけ方・タスクフォームの入力（複数の TC で共通）。文言は製品の messages から。 */
import { expect, type Locator, type Page } from '@playwright/test';
import { messages } from './messages.js';

const t = messages.tasks;

/** タスク一覧の表の行（タスク名で絞る）。 */
export function listRow(page: Page, name: string): Locator {
  return page.locator('table.task-table tbody tr').filter({ hasText: name });
}

export function mainNav(page: Page): Locator {
  return page.getByRole('navigation', { name: messages.nav.label });
}

export function heading1(page: Page, name: string): Locator {
  return page.getByRole('heading', { level: 1, name });
}

export interface TaskFormValues {
  name?: string;
  project?: string; // プロジェクト名（登録のときだけ）
  process?: string;
  status?: string;
  plannedStartDate?: string;
  plannedEndDate?: string;
  plannedHours?: string;
  actualHours?: string;
  plannedAssignee?: string;
  actualAssignee?: string;
  progress?: string;
  memo?: string;
}

/** タスクのフォーム（SCR-09）に入力する。渡した項目だけ。保存は押さない。 */
export async function fillTaskForm(scope: Page | Locator, v: TaskFormValues): Promise<void> {
  const l = t.detail.label;
  const req = messages.common.requiredMark;
  if (v.name !== undefined) await scope.getByLabel(`${l.name}${req}`, { exact: true }).fill(v.name);
  if (v.project !== undefined)
    await scope
      .getByLabel(`${l.projectId}${req}`, { exact: true })
      .selectOption({ label: v.project });
  if (v.process !== undefined)
    await scope.getByLabel(l.processId, { exact: true }).selectOption({ label: v.process });
  if (v.status !== undefined)
    await scope.getByLabel(`${l.statusId}${req}`, { exact: true }).selectOption({
      label: await optionLabel(scope.getByLabel(`${l.statusId}${req}`, { exact: true }), v.status),
    });
  if (v.plannedStartDate !== undefined)
    await scope.getByLabel(l.plannedStartDate, { exact: true }).fill(v.plannedStartDate);
  if (v.plannedEndDate !== undefined)
    await scope.getByLabel(l.plannedEndDate, { exact: true }).fill(v.plannedEndDate);
  if (v.plannedHours !== undefined)
    await scope.getByLabel(l.plannedHours, { exact: true }).fill(v.plannedHours);
  if (v.actualHours !== undefined)
    await scope.getByLabel(l.actualHours, { exact: true }).fill(v.actualHours);
  if (v.plannedAssignee !== undefined)
    await scope
      .getByLabel(l.plannedAssigneeId, { exact: true })
      .selectOption({ label: v.plannedAssignee });
  if (v.actualAssignee !== undefined)
    await scope
      .getByLabel(l.actualAssigneeId, { exact: true })
      .selectOption({ label: v.actualAssignee });
  if (v.progress !== undefined)
    await scope.getByLabel(l.progress, { exact: true }).fill(v.progress);
  if (v.memo !== undefined) await scope.getByLabel(l.memo, { exact: true }).fill(v.memo);
}

export async function saveTaskForm(scope: Page | Locator): Promise<void> {
  await scope.getByRole('button', { name: t.detail.save, exact: true }).click();
}

/** 画面が「通常の状態」で開いたこと（ナビゲーションが出た）を待つ。 */
export async function waitForShell(page: Page): Promise<void> {
  await expect(mainNav(page)).toBeVisible();
}

/** select の選択肢のうち、表示が「完了」でも「✓ 完了」でも name で終わるものの表示名（選択肢が読み込まれるまで待つ）。 */
export async function optionLabel(select: Locator, name: string): Promise<string> {
  const find = async (): Promise<string | undefined> => {
    const labels = await select.locator('option').allTextContents();
    return labels.find((x) => x === name) ?? labels.find((x) => x.endsWith(name));
  };
  await expect.poll(find, { message: `選択肢に ${name} がありません` }).toBeDefined();
  return (await find()) ?? name;
}
