/**
 * TC-217 CSV 出力と往復（REQ-047・051）
 * TC-218 CSV 取り込み（REQ-048〜050・052）。あわせて TC-216 の「CSV 取り込みの記録」を確認する。
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { CSV_COLUMN_HEADERS } from '../support/csv-headers.js';
import { IMPORT_HEADER, parseCsv, readCsv, writeCsv } from '../support/csv.js';
import { accountId, jst, makeProject, makeTask, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { E2E_DIR } from '../support/env.js';
import { messages } from '../support/messages.js';
import { setReauthAgo } from '../support/time.js';
import { expect, test } from '../fixtures/index.js';

const ci = messages.csvImport;
const OUT = join(E2E_DIR, '.output', 'csv');

interface ListedTask {
  name: string;
  status: { name: string };
  process: { name: string } | null;
  plannedStartDate: string | null;
  plannedEndDate: string | null;
  plannedHours: string | null;
  actualHours: string | null;
  plannedAssignee: { displayName: string } | null;
  actualAssignee: { displayName: string } | null;
  actualStartAt: string | null;
  actualEndAt: string | null;
  progress: number;
  memo: string | null;
}

async function tasksOf(page: Page, projectId: string): Promise<Map<string, ListedTask>> {
  const res = await apiOf(page).ok<{ items: ListedTask[] }>(
    'GET',
    `/tasks?projectId=${projectId}&limit=100`,
  );
  return new Map(res.items.map((t) => [t.name, t]));
}

/** 取り込み画面で、ファイルを選んで検査する。 */
async function inspect(page: Page, path: string): Promise<void> {
  await setReauthAgo('e2e-admin', 0); // 確定の再認証（直近 5 分以内）を有効にしておく
  await page.goto('/admin/csv-import');
  await page.getByTestId('csv-file-input').setInputFiles(path);
  await page.getByRole('button', { name: ci.upload.inspect, exact: true }).click();
}

test.describe('[TC-217] CSV 出力と往復', () => {
  test('[TC-217] 絞り込み・並べ替え後に出力 → そのファイルを取り込むと全項目が一致', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(120_000);
    mkdirSync(OUT, { recursive: true });
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('X');
    const p = await makeProject(api, state, `${tag}出力PJ`, ['memberA', 'memberB']);
    const proc = await api.ok<{ id: string }>('POST', `/projects/${p.id}/processes`, {
      name: '設計E',
    });
    const a = await accountId(state, 'memberA');
    const b = await accountId(state, 'memberB');
    const names = {
      e1: `=1+1式${tag}`, // 先頭が = の値（出力で ' が付き、取り込みで外れる）
      e2: `${tag}-E2`,
      e3: `${tag}-E3`,
      e4: `${tag}-E4`,
      e5: `${tag}-E5`,
    };
    await makeTask(api, p.id, {
      name: names.e1,
      status: '未対応',
      processId: proc.id,
      plannedStartDate: jst(-3),
      plannedEndDate: jst(4),
      plannedHours: '8',
      plannedAssigneeId: a,
      progress: 10,
      memo: 'メモ,カンマ\n"引用"と2行目',
    });
    await makeTask(api, p.id, {
      name: names.e2,
      status: '対応中',
      plannedAssigneeId: b,
      actualAssigneeId: a,
      actualHours: '3.5',
      progress: 50,
    });
    await makeTask(api, p.id, {
      name: names.e3,
      status: '完了',
      plannedEndDate: jst(-10),
      plannedAssigneeId: a,
      actualAssigneeId: a,
      plannedHours: '2.25',
      actualHours: '2',
      actualStartAt: `${jst(-12)}T09:00:00+09:00`,
      actualEndAt: `${jst(-10)}T17:30:00+09:00`,
      progress: 100,
    });
    await makeTask(api, p.id, { name: names.e4, status: '対応中', plannedAssigneeId: b });
    await makeTask(api, p.id, {
      name: names.e5,
      status: '未対応',
      plannedAssigneeId: a,
      plannedEndDate: jst(9),
    });

    // 絞り込み（予定担当者 A）・並べ替え（タスク名の降順）して出力
    await page.goto(`/tasks?project=${p.id}&plan=${a}&sort=name:desc`);
    await expect(page.locator('table.task-table tbody tr:not([aria-hidden="true"])')).toHaveCount(
      3,
    );
    const button = page.getByRole('button', { name: messages.csvImport.export.buttonLabel(3) });
    await expect(button).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const file = join(OUT, `tc217-${tag}.csv`);
    await download.saveAs(file);
    const rows = readCsv(file);

    // 表示中の行だけ（3 行）。見出しは列の定義どおり。並びは画面と同じ（名前の降順）
    expect(rows[0]).toEqual(CSV_COLUMN_HEADERS);
    expect(rows.length - 1).toBe(3);
    const col = (h: string) => CSV_COLUMN_HEADERS.indexOf(h);
    const taskCol = col('タスク');
    const shown = rows.slice(1).map((r) => r[taskCol]);
    expect(shown).toContain(`'${names.e1}`); // 先頭の = は ' で無害化
    expect(shown).toContain(names.e3);
    expect(shown).toContain(names.e5);
    expect(shown.join('|')).not.toContain(names.e2);
    expect(shown.join('|')).not.toContain(names.e4);
    expect(shown[0]).toBe(names.e5); // 降順：'=…' < E3 < E5 のため E5 が先頭

    // 往復：案件名だけ新しいプロジェクトに差し替えて取り込む
    const newName = `${tag}取込先PJ`;
    const projCol = col('案件名');
    const imp = rows.map((r, i) => (i === 0 ? r : r.map((v, j) => (j === projCol ? newName : v))));
    const impFile = join(OUT, `tc217-${tag}-import.csv`);
    writeCsv(impFile, imp);
    await inspect(page, impFile);
    await expect(page.getByText(ci.review.tasks(3))).toBeVisible();
    await expect(page.getByText(ci.review.newProjects(1))).toBeVisible();
    await page.getByRole('button', { name: ci.review.commit, exact: true }).click();
    await page
      .getByRole('alertdialog', { name: ci.review.confirmTitle })
      .getByRole('button', { name: ci.review.confirmRun, exact: true })
      .click();
    await expect(page.getByText(ci.done.heading(3))).toBeVisible();

    // 全項目が一致（案件名以外）
    const newProject = (await sql(`SELECT id FROM projects WHERE name = $1`, [newName]))[0]?.['id'];
    const before = await tasksOf(page, p.id);
    const after = await tasksOf(page, String(newProject));
    expect(after.size).toBe(3);
    for (const n of [names.e1, names.e3, names.e5]) {
      const x = before.get(n);
      const y = after.get(n);
      expect(y, `${n} が取り込まれていません`).toBeDefined();
      expect(y).toMatchObject({
        name: x?.name,
        status: { name: x?.status.name },
        plannedStartDate: x?.plannedStartDate,
        plannedEndDate: x?.plannedEndDate,
        plannedHours: x?.plannedHours,
        actualHours: x?.actualHours,
        plannedAssignee:
          x?.plannedAssignee === null ? null : { displayName: x?.plannedAssignee?.displayName },
        actualAssignee:
          x?.actualAssignee === null ? null : { displayName: x?.actualAssignee?.displayName },
        progress: x?.progress,
      });
      expect(await memoOf(String(newProject), n)).toBe(await memoOf(p.id, n));
      expect(y?.process?.name ?? null).toBe(x?.process?.name ?? null);
      expect(y?.actualStartAt ?? null).toBe(x?.actualStartAt ?? null);
      expect(y?.actualEndAt ?? null).toBe(x?.actualEndAt ?? null);
    }
  });
});

test.describe('[TC-218] CSV 取り込み', () => {
  test('[TC-218] エラーを含むファイルは 0 件登録で、行番号・No.・理由が一覧に出る', async ({
    page,
    loginAs,
  }) => {
    mkdirSync(OUT, { recursive: true });
    await loginAs(page, 'admin');
    const tag = uniq('Y');
    const proj = `${tag}エラー試験PJ`;
    const rows = [
      ['No.', ...IMPORT_HEADER],
      [
        '1',
        '新規開発',
        proj,
        '正常な行',
        '未対応',
        '2026/9/30',
        '8',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ],
      [
        '2',
        '新規開発',
        proj,
        '日付が不正',
        '未対応',
        '2026/13/45',
        '8',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ],
      [
        '3',
        '新規開発',
        proj,
        '状態が不正',
        '存在しない状態',
        '2026/9/30',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ],
      [
        '4',
        '新規開発',
        proj,
        '工数が不正',
        '未対応',
        '2026/9/30',
        '1.234',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ],
      ['5', '新規開発', proj, '', '未対応', '2026/9/30', '', '', '', '', '', '', '', '', ''],
    ];
    const file = join(OUT, `tc218-${tag}-errors.csv`);
    writeCsv(file, rows);
    await inspect(page, file);

    await expect(page.getByRole('heading', { name: ci.errors.heading })).toBeVisible();
    const table = page.getByRole('table', { name: ci.errors.tableLabel });
    const body = table.locator('tbody tr');
    await expect(body).toHaveCount(4); // 2〜5 行目（1 行目は正常）
    // 行番号・No.・理由
    await expect(body.nth(0)).toContainText(/日付|2026\/13\/45/);
    await expect(body.nth(0).locator('td').nth(1)).toHaveText('2');
    await expect(body.nth(1).locator('td').nth(1)).toHaveText('3');
    await expect(body.nth(1)).toContainText('存在しない状態');
    await expect(body.nth(2).locator('td').nth(1)).toHaveText('4');
    await expect(body.nth(3).locator('td').nth(1)).toHaveText('5');
    await expect(page.getByText(ci.errors.summary(4)).first()).toBeVisible();
    // 1 件も登録されていない（プロジェクトも作られない）
    expect(await sql(`SELECT 1 FROM projects WHERE name = $1`, [proj])).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM tasks WHERE name = '正常な行'`)).toHaveLength(0);
  });

  test('[TC-218] 正常なファイル：未知の担当者名の対応付け・案件名からのプロジェクト自動作成・履歴に取り込みの記録', async ({
    page,
    loginAs,
    state,
  }) => {
    mkdirSync(OUT, { recursive: true });
    await loginAs(page, 'admin');
    const tag = uniq('Z');
    const proj = `${tag}取込PJ`;
    const unknown = `未知の${tag}`;
    const rows = [
      ['No.', ...IMPORT_HEADER],
      [
        '1',
        '新規開発',
        proj,
        'タスクA',
        '未対応',
        '2026/9/30',
        '8',
        unknown,
        '',
        '',
        '',
        '',
        '設計',
        '2026/9/1',
        '10',
        '',
      ],
      [
        '2',
        '新規開発',
        proj,
        'タスクB',
        '対応中',
        '2026/10/15',
        '4.5',
        state.accounts.memberA.displayName,
        '',
        '',
        '',
        '',
        '設計',
        '',
        '50',
        'メモB',
      ],
      [
        '3',
        '新規開発',
        proj,
        'タスクC',
        '',
        '2026/11/1',
        '',
        unknown,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ],
    ];
    const file = join(OUT, `tc218-${tag}-ok.csv`);
    writeCsv(file, rows);
    await inspect(page, file);

    // 確認：新しいプロジェクト・工程、担当者の対応付け（未知の名前だけ）
    await expect(page.getByRole('heading', { name: ci.review.heading })).toBeVisible();
    await expect(page.getByText(ci.review.tasks(3))).toBeVisible();
    await expect(page.getByText(ci.review.newProjects(1))).toBeVisible();
    await expect(page.getByText(ci.review.newProcesses(1))).toBeVisible();
    const mapping = page.getByRole('table', { name: ci.review.mappingTable });
    await expect(mapping).toContainText(unknown);
    await expect(mapping).not.toContainText(state.accounts.memberA.displayName);
    // 未選択のままでは確定できない（案内が出る）
    await page.getByRole('button', { name: ci.review.commit, exact: true }).click();
    await expect(page.getByText(ci.review.unselectedAlert(1)).first()).toBeVisible();
    // 対応付け：memberB に割り当てる
    await page.getByRole('combobox', { name: ci.review.selectLabel(unknown) }).click();
    await page.getByRole('option', { name: state.accounts.memberB.displayName }).click();
    await expect(page.getByRole('combobox', { name: ci.review.selectLabel(unknown) })).toHaveValue(
      state.accounts.memberB.displayName,
    );
    await page.getByRole('button', { name: ci.review.commit, exact: true }).click();
    await page
      .getByRole('alertdialog', { name: ci.review.confirmTitle })
      .getByRole('button', { name: ci.review.confirmRun, exact: true })
      .click();
    await expect(page.getByText(ci.done.heading(3))).toBeVisible();

    // 反映：プロジェクトが自動作成され、対応付けた担当者で登録される
    const pid = String((await sql(`SELECT id FROM projects WHERE name = $1`, [proj]))[0]?.['id']);
    const created = await tasksOf(page, pid);
    expect(created.size).toBe(3);
    expect(created.get('タスクA')?.plannedAssignee?.displayName).toBe(
      state.accounts.memberB.displayName,
    );
    expect(created.get('タスクC')?.plannedAssignee?.displayName).toBe(
      state.accounts.memberB.displayName,
    );
    expect(created.get('タスクB')?.plannedAssignee?.displayName).toBe(
      state.accounts.memberA.displayName,
    );
    expect(created.get('タスクA')?.status.name).toBe('未対応');
    expect(created.get('タスクC')?.status.name).toBe('未対応'); // 空欄は先頭の状態
    expect(created.get('タスクB')?.plannedHours).toBe('4.50');
    expect(await memoOf(pid, 'タスクB')).toBe('メモB');
    expect(created.get('タスクA')?.process?.name).toBe('設計');
    // 対応付けた担当者はメンバーに追加される
    const members = await sql(
      `SELECT u.login_id FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = $1 AND m.deleted_at IS NULL`,
      [pid],
    );
    expect(members.map((m) => m['login_id'])).toEqual(
      expect.arrayContaining([state.accounts.memberA.loginId, state.accounts.memberB.loginId]),
    );

    // [TC-216] 取り込みの記録：プロジェクトの変更履歴に「CSV 取り込み（3件を登録）」
    await page.goto(`/projects/${pid}/history`);
    await expect(page.getByText(messages.projectHistory.importRow(3)).first()).toBeVisible();
    await expect(page.getByText(state.accounts.admin.displayName).first()).toBeVisible();
    // 読み込んだ直後の同じファイルは「以前に取り込んだファイルと同じ内容」と警告される
    await inspect(page, file);
    await expect(page.getByText(ci.review.warnings.DUPLICATE_FILE)).toBeVisible();
    expect(parseCsv('a,b').length).toBe(1);
  });
});

/** 一覧の API はメモを返さないので、メモは DB から読む。 */
async function memoOf(projectId: string, name: string): Promise<string | null> {
  const rows = await sql(`SELECT memo FROM tasks WHERE project_id = $1 AND name = $2`, [
    projectId,
    name,
  ]);
  return (rows[0]?.['memo'] as string | null) ?? null;
}
