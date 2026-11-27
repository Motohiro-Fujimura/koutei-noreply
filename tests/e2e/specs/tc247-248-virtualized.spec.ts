/**
 * TC-247 かんばんの長い列（仮想化。K1。設計 7.7.2・7.7.5・9.3、ADR-012）
 * TC-248 ダッシュボードの長い期限一覧（仮想化。D1。設計 5.10・7.5、ADR-012）
 * テスト計画書 4.3。K1・D1 の実装後に流す（実装前は失敗する）。各 TC は自分のプロジェクトを作る。
 * 件数は DOM の数ではなく、データの数の印（data-card-count・aria-setsize・aria-rowcount）で確かめる。
 */
import type { Locator, Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { makeProject, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { messages } from '../support/messages.js';
import { expect, test } from '../fixtures/index.js';

const dash = messages.dashboard;
/** ↓ を押す間隔。120 ms の連打では約半分を取りこぼす（K1 の申し送り）ため、合否の試験は 250 ms。120 ms は所見の試験で記録する。 */
const KEY_INTERVAL_MS = 250;

/** 状態名を指定して、タスクを SQL で入れる（E2E 専用 DB のみ）。並びは名前の連番（sort_key の昇順）。 */
async function bulkIn(
  projectId: string,
  prefix: string,
  status: string,
  count: number,
  extra: { overdue?: boolean; soon?: boolean } = {},
): Promise<void> {
  const end = extra.overdue
    ? `(now() AT TIME ZONE 'Asia/Tokyo')::date - (1 + g % 20)`
    : extra.soon
      ? `(now() AT TIME ZONE 'Asia/Tokyo')::date + (1 + g % 2)`
      : 'NULL';
  await sql(
    `INSERT INTO tasks (project_id, name, status_id, sort_key, progress, planned_end_date, created_by, updated_by)
     SELECT $1::uuid, $2 || '-' || lpad(g::text, 4, '0'),
            (SELECT id FROM statuses WHERE name = $3 AND deleted_at IS NULL LIMIT 1),
            'z' || lpad(g::text, 8, '0'), 0, ${end},
            (SELECT id FROM users WHERE login_id = 'e2e-admin'), (SELECT id FROM users WHERE login_id = 'e2e-admin')
       FROM generate_series(1, $4::int) AS g`,
    [projectId, prefix, status, count],
  );
}

/** 状態の列のタスク名を、並び（sort_key・id）の順に。 */
async function orderIn(projectId: string, status: string): Promise<string[]> {
  const rows = await sql(
    `SELECT t.name FROM tasks t JOIN statuses s ON s.id = t.status_id
      WHERE t.project_id = $1 AND s.name = $2 AND t.deleted_at IS NULL
      ORDER BY t.sort_key COLLATE "C", t.id`,
    [projectId, status],
  );
  return rows.map((r) => String(r['name']));
}

function column(page: Page, status: string): Locator {
  return page
    .locator('section.kanban-col')
    .filter({ has: page.locator('h2', { hasText: status }) });
}

const cardByName = (col: Locator, name: string): Locator =>
  col.locator('li[data-card-id]').filter({ hasText: name });

/** 列の縦スクロールの枠。 */
const scroller = (col: Locator): Locator => col.locator('div.kanban-scroll');

test.describe('[TC-247] かんばんの長い列（仮想化）', () => {
  test('[TC-247] 120 枚・60 枚・30 枚の列：件数の印・末尾への到達・ポインター・キーボード・焦点・Tab・例外なし', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(420_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && /Maximum update depth exceeded/.test(m.text())) {
        errors.push(`console: ${m.text().slice(0, 120)}`);
      }
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const tag = uniq('K');
    const p = await makeProject(apiOf(page), state, `${tag}長い列PJ`, ['memberA']);
    await bulkIn(p.id, `${tag}-A`, '未対応', 120);
    await bulkIn(p.id, `${tag}-B`, '対応中', 60);
    await bulkIn(p.id, `${tag}-C`, '対応済み', 30);
    await page.goto(`/kanban?project=${p.id}`);

    const colA = column(page, '未対応');
    const colB = column(page, '対応中');
    const colC = column(page, '対応済み');
    await expect(colA).toHaveAttribute('data-card-count', '120');
    await expect(colB).toHaveAttribute('data-card-count', '60');
    await expect(colC).toHaveAttribute('data-card-count', '30');

    // ① 件数の印：見出し・data-card-count・aria-setsize が 120。DOM の枚数はそれより少ない。列を末尾までスクロールすると 120 枚目に届く
    await expect(colA.locator('h2')).toContainText('120');
    await expect(colA.locator('li[data-card-id]').first()).toHaveAttribute('aria-setsize', '120');
    const rendered = await colA.locator('li[data-card-id]').count();
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(120);
    await expect(async () => {
      await scroller(colA).evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect(cardByName(colA, `${tag}-A-0120`)).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(cardByName(colA, `${tag}-A-0120`)).toHaveAttribute('aria-posinset', '120');
    await scroller(colA).evaluate((el) => {
      el.scrollTop = 0;
    });

    // ⑦ 30 枚ちょうどの列は全部が DOM にある
    await expect(colC.locator('li[data-card-id]')).toHaveCount(30);
    await expect(colC.locator('li[data-card-id]').last()).toHaveAttribute('aria-setsize', '30');

    // ② ポインター：120 枚の列の先頭のカードを、60 枚の列の下のほうへ運ぶ（列の下端で待って自動の縦スクロール）
    const beforeB = await orderIn(p.id, '対応中');
    const first = cardByName(colA, `${tag}-A-0001`);
    const src = (await first.boundingBox())!;
    await page.mouse.move(src.x + src.width / 2, src.y + 10);
    await page.mouse.down();
    await page.mouse.move(src.x + src.width / 2 + 12, src.y + 24, { steps: 6 });
    const bBox = (await scroller(colB).boundingBox())!;
    const px = bBox.x + bBox.width / 2;
    const py = Math.min(bBox.y + bBox.height - 8, 890); // 画面の中
    await page.mouse.move(px, py, { steps: 25 });
    // 下端で待つ。ポインターを小さく動かし続ける（動きが止まると自動スクロールの向きが消える実装があるため）
    let wiggle = 0;
    let lastTops: number[] = [];
    await expect
      .poll(
        async () => {
          await page.mouse.move(px, py - (wiggle++ % 2) * 2);
          lastTops = await page.evaluate(() =>
            [...document.querySelectorAll('div.kanban-scroll')].map((e) => Math.round(e.scrollTop)),
          );
          return lastTops[1] ?? 0;
        },
        { timeout: 90_000, intervals: [250] },
      )
      .toBeGreaterThan(4500); // 約 17 枚目より下（1 枚 約 258px）
    // 記録は待ちの後に 1 回だけ（RVG-011）
    console.log(
      '[TC-247] 縦スクロール量（列ごと。最後の値）',
      JSON.stringify(lastTops),
      'pointer y',
      py,
    );
    await page.mouse.up();
    await expect
      .poll(async () => (await orderIn(p.id, '対応中')).includes(`${tag}-A-0001`), {
        timeout: 20_000,
      })
      .toBe(true);
    const afterB = await orderIn(p.id, '対応中');
    expect(afterB.indexOf(`${tag}-A-0001`)).toBeGreaterThan(15); // 下のほうに置かれた
    expect(afterB.filter((n) => n !== `${tag}-A-0001`)).toEqual(beforeB); // 他のカードの並びは変わらない
    await expect(colA).toHaveAttribute('data-card-count', '119');
    await expect(colB).toHaveAttribute('data-card-count', '61');

    // ③④ キーボード：Space → ↓ を 40 回（描画の範囲を越える）→ Space で置く。読み上げの位置が 1 ずつ進む。置いた後の焦点はそのカードの中
    const live = page.locator('[id^="DndLiveRegion"]');
    const spoken = async (): Promise<string> => ((await live.first().textContent()) ?? '').trim();
    // ドラッグの間の自動スクロールで列が動いているので、先頭へ戻してから次の操作を始める
    await scroller(colA).evaluate((el) => {
      el.scrollTop = 0;
    });
    const mover = cardByName(colA, `${tag}-A-0002`);
    await mover.focus();
    await page.keyboard.press('Space');
    await expect.poll(spoken).toContain('つかみました');
    for (let i = 1; i <= 40; i++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(KEY_INTERVAL_MS);
      await expect.poll(spoken, { timeout: 5000 }).toContain(`${i + 1}番目`);
    }
    console.log(`[TC-247] ↓ の押す間隔 ${KEY_INTERVAL_MS} ms で 40 回、41 番目まで届いた`);
    await page.keyboard.press('Space');
    await expect.poll(spoken).toContain('置きました');
    await expect
      .poll(async () => (await orderIn(p.id, '未対応')).indexOf(`${tag}-A-0002`), {
        timeout: 20_000,
      })
      .toBe(40);
    const inCard = await page.evaluate(() => {
      const a = document.activeElement;
      return a?.closest('li[data-card-id]')?.textContent ?? '';
    });
    expect(inCard, '置いた後の焦点がそのカードの中にある').toContain(`${tag}-A-0002`);

    // 別のカードで Esc：元の位置に戻り、DB は変わらない。焦点はそのカードの中
    await scroller(colB).evaluate((el) => {
      el.scrollTop = 0;
    });
    const orderBefore = await orderIn(p.id, '対応中');
    const other = cardByName(colB, orderBefore[0] ?? '');
    await other.focus();
    await page.keyboard.press('Space');
    await expect.poll(spoken).toContain('つかみました');
    await page.keyboard.press('ArrowDown');
    await expect.poll(spoken).toContain('2番目');
    await expect(async () => {
      await page.keyboard.press('Escape');
      expect(await spoken()).toContain('取り消しました');
    }).toPass({ timeout: 15_000 });
    expect(await orderIn(p.id, '対応中')).toEqual(orderBefore);
    const inCardAfterEsc = await page.evaluate(
      () => document.activeElement?.closest('li[data-card-id]')?.textContent ?? '',
    );
    expect(inCardAfterEsc).toContain(orderBefore[0] ?? '?');

    // ⑤ Tab で列の中を 15 枚分進み、焦点が次の列へ飛ばない
    await scroller(colA).evaluate((el) => {
      el.scrollTop = 0;
    });
    const firstOfA = colA.locator('li[data-card-id]').first();
    await firstOfA.focus();
    const seen = new Set<string>();
    for (let i = 0; i < 120 && seen.size < 15; i++) {
      await page.keyboard.press('Tab');
      const at = await page.evaluate(() => {
        const a = document.activeElement;
        const li = a?.closest('li[data-card-id]');
        const col = a?.closest('section.kanban-col');
        return {
          id: li?.getAttribute('data-card-id') ?? '',
          colTitle: col?.querySelector('h2')?.textContent ?? '',
        };
      });
      expect(at.colTitle, `Tab ${i + 1} 回目の焦点が列 A の中にある`).toContain('未対応');
      if (at.id !== '') seen.add(at.id);
    }
    expect(seen.size).toBeGreaterThanOrEqual(15);

    // ⑥ 例外・無限ループの警告が 0 件
    expect(errors).toEqual([]);
  });
});

test.describe('[TC-247 所見] ↓ の連打', () => {
  test('[TC-247 所見] ↓ を 120 ms 間隔で 40 回押したときに届く位置を記録する（合否に使わない）', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const tag = uniq('R');
    const p = await makeProject(apiOf(page), state, `${tag}連打PJ`, ['memberA']);
    await bulkIn(p.id, `${tag}-A`, '未対応', 120);
    await page.goto(`/kanban?project=${p.id}`);
    const colA = column(page, '未対応');
    await expect(colA).toHaveAttribute('data-card-count', '120');
    const live = page.locator('[id^="DndLiveRegion"]');
    await cardByName(colA, `${tag}-A-0001`).focus();
    await page.keyboard.press('Space');
    await expect(live.first()).toContainText('つかみました');
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(1500);
    const text = ((await live.first().textContent()) ?? '').trim();
    console.log('[TC-247 所見] 120 ms 間隔で 40 回押した後の読み上げ：', text);
    await page.keyboard.press('Escape');
  });
});

test.describe('[TC-248] ダッシュボードの長い期限一覧（仮想化）', () => {
  test('[TC-248] 320 件：件数の印の一致・描かれる行は件数より少ない・末尾への到達・詳細を開く・列幅が揺れない・空白の行に印がない', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const tag = uniq('D');
    const p = await makeProject(apiOf(page), state, `${tag}長い一覧PJ`, ['memberA']);
    const OVERDUE = 200;
    const SOON = 120;
    const N = OVERDUE + SOON;
    await bulkIn(p.id, `${tag}-O`, '未対応', OVERDUE, { overdue: true });
    await bulkIn(p.id, `${tag}-S`, '未対応', SOON, { soon: true });

    await page.goto(`/?project=${p.id}`);
    await expect(page.getByRole('heading', { level: 1, name: dash.title })).toBeVisible();
    // ① タイルの件数の和＝見出しの「（N件）」＝aria-rowcount − 1
    await expect(page.locator('section.dash-tile-overdue .dash-count')).toHaveText(
      dash.overdue.count(OVERDUE),
    );
    await expect(page.locator('section.dash-tile-soon .dash-count')).toHaveText(
      dash.soon.count(SOON),
    );
    await expect(
      page.getByRole('heading', { level: 2, name: dash.dueList.title(N) }),
    ).toBeVisible();
    const table = page.locator('section[aria-labelledby="dash-due-title"] table');
    await expect(table).toHaveAttribute('aria-rowcount', String(N + 1));

    // ② 描かれた行（tbody tr[data-task-id]）は N より少なく、枠を末尾までスクロールすると最後の行に届く
    const rows = table.locator('tbody tr[data-task-id]');
    const drawn = await rows.count();
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(N);
    const widths = async (): Promise<number[]> =>
      table
        .locator('thead th')
        .evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().width)));
    const widthsBefore = await widths();
    const scroll = page.locator('.dash-due-scroll');
    await expect(async () => {
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect(rows.last()).toHaveAttribute('aria-rowindex', String(N + 1), { timeout: 1000 });
    }).toPass({ timeout: 30_000 });

    // ④ スクロールしても列幅が変わらない
    expect(await widths()).toEqual(widthsBefore);

    // ⑤ 空白の行（data-task-id のない行）は aria-hidden で、行として数えられない
    const blanks = await table
      .locator('tbody tr:not([data-task-id])')
      .evaluateAll((trs) => trs.map((tr) => tr.getAttribute('aria-hidden')));
    expect(blanks.every((v) => v === 'true')).toBe(true);

    // ③ 最後の行のタスク名から SCR-09 が開く
    const last = rows.last();
    const lastId = await last.getAttribute('data-task-id');
    await last.getByRole('link').first().click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${lastId}`));
    expect(errors).toEqual([]);
  });

  test('[TC-248 焦点] 焦点を行に置いたまま期限一覧をスクロールしても、表の高さが保たれ（間の高さが消えず）、見える範囲が空白にならない（RVG-001）', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAs(page, 'admin');
    const tag = uniq('F');
    const p = await makeProject(apiOf(page), state, `${tag}焦点PJ`, ['memberA']);
    await bulkIn(p.id, `${tag}-O`, '未対応', 400, { overdue: true });
    await bulkIn(p.id, `${tag}-S`, '未対応', 200, { soon: true });
    await page.goto(`/?project=${p.id}`);
    const table = page.locator('section[aria-labelledby="dash-due-title"] table');
    await expect(table).toHaveAttribute('aria-rowcount', '601');
    const rows = table.locator('tbody tr[data-task-id]');
    await expect(rows.first()).toBeVisible();
    const scroll = page.locator('.dash-due-scroll');
    const tableHeight = (): Promise<number> =>
      table.evaluate((el) => Math.round(el.getBoundingClientRect().height));
    const h0 = await tableHeight();
    // 表の高さは、行が実際に描かれて高さが測られるたびに、見込み（1 行 37px）と実寸（36px）の差の分だけ少しずつ縮む（焦点の有無によらない。
    // 1 行あたり 2px 以内の差として許す）。焦点のある行を足したために間の高さが消える不具合（RVG-001）では、数万 px 縮む
    const SLACK = 600 * 2;
    const heightOk = async (label: string): Promise<void> => {
      const h = await tableHeight();
      expect(h, `${label}：表の高さが増えていない`).toBeLessThanOrEqual(h0 + 1);
      expect(
        h,
        `${label}：表の高さが縮みすぎていない（間の高さが消えていない）`,
      ).toBeGreaterThanOrEqual(h0 - SLACK);
      const sh = await scroll.evaluate((el) => el.scrollHeight);
      expect(Math.abs(sh - h), `${label}：スクロールの高さと表の高さが一致`).toBeLessThanOrEqual(2);
    };

    // 先頭の行のリンクに焦点を置く（焦点のある行は、見える範囲の外でも描き続ける）
    const firstId = (await rows.first().getAttribute('data-task-id')) ?? '';
    await rows.first().getByRole('link').first().focus();

    // 途中・末尾までスクロールする。表の高さは変わらず、見える範囲には必ず行があり（空白に見えない）、焦点も保たれる
    for (const ratio of [0.25, 0.5, 0.75, 1]) {
      await scroll.evaluate((el, r) => {
        el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) * r);
      }, ratio);
      await expect
        .poll(
          async () =>
            scroll.evaluate((el) => {
              const box = el.getBoundingClientRect();
              const head = el.querySelector('thead')?.getBoundingClientRect().height ?? 0;
              return [...el.querySelectorAll('tbody tr[data-task-id]')].filter((tr) => {
                const r = tr.getBoundingClientRect();
                return r.bottom > box.top + head && r.top < box.bottom && r.height > 0;
              }).length;
            }),
          { timeout: 10_000, message: `スクロール ${ratio * 100}% で見える範囲に行がある` },
        )
        .toBeGreaterThan(2);
      await heightOk(`スクロール ${ratio * 100}%`);
      const focusedId = await page.evaluate(
        () =>
          document.activeElement?.closest('tr[data-task-id]')?.getAttribute('data-task-id') ?? '',
      );
      expect(focusedId, '焦点が先頭の行に残っている').toBe(firstId);
    }
    // 上へ戻しても同じ
    await scroll.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(rows.first()).toHaveAttribute('data-task-id', firstId);
    await heightOk('上へ戻した後');
    expect(errors).toEqual([]);
  });
});
