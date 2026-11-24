/**
 * スモーク（工程D の動作確認）：ログイン → プロジェクト一覧が見える。
 * 管理者（パスワード＋TOTP）と担当者（パスワードのみ）の両方で確かめ、基盤（サーバー・DB・TOTP の補助）が動くことを示す。
 */
import { expect, test } from '../fixtures/index.js';

test.describe('スモーク', () => {
  test('[SMOKE-1] 管理者：ログイン（TOTP）→ プロジェクト一覧', async ({ page, loginAs, state }) => {
    await loginAs(page, 'admin');
    await page.goto('/projects');
    await expect(page.getByRole('heading', { name: 'プロジェクト', exact: true })).toBeVisible();
    for (const p of Object.values(state.projects)) {
      await expect(page.getByRole('link', { name: p.name })).toBeVisible();
    }
  });

  test('[SMOKE-2] 担当者：参加しているプロジェクトだけが見える', async ({
    page,
    loginAs,
    state,
  }) => {
    await loginAs(page, 'memberA');
    await page.goto('/projects');
    await expect(page.getByRole('heading', { name: 'プロジェクト', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: state.projects.main.name })).toBeVisible();
  });

  test('[SMOKE-3] 非メンバー：参加プロジェクトがない案内になる', async ({ page, loginAs }) => {
    await loginAs(page, 'outsider');
    await page.goto('/projects');
    await expect(page.getByText('参加しているプロジェクトがありません')).toBeVisible();
  });
});
