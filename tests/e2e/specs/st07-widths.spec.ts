/**
 * ST-07：UI-008（端の影）・UI-004（名札）・UI-009〜014 の軽微な点を、画面の幅 1280・1024・768px で確かめる。
 *  - 製品のコードは変えない。測るだけ（結果は ST07_OUT の下へ JSON Lines で書き、画像は試験用のデータだけが写る）。
 *  - 専用の設定（playwright.st07.config.ts）が立てる印（E2E_DEDICATED=st07）と ST07_OUT（空でない）の両方がそろわなければ
 *    全件スキップ。通常の pnpm e2e では対象にもならない（RVF-066）。
 */
import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { makeProject, makeTask, uniq, accountId, jst } from '../support/data.js';
import { sql } from '../support/db.js';
import { expect, test } from '../fixtures/index.js';

const OUT = (process.env['ST07_OUT'] ?? '').trim() === '' ? undefined : process.env['ST07_OUT'];
test.skip(
  process.env['E2E_DEDICATED'] !== 'st07' || OUT === undefined,
  'ST-07 専用の設定（playwright.st07.config.ts）と ST07_OUT がそろっていない',
);
const WIDTHS = [1280, 1024, 768] as const;

function rec(width: number, key: string, value: unknown): void {
  if (OUT === undefined) return;
  mkdirSync(OUT, { recursive: true });
  appendFileSync(join(OUT, 'measure.jsonl'), `${JSON.stringify({ width, key, value })}\n`);
}

async function opacities(frame: Locator): Promise<{ before: number; after: number }> {
  return frame.evaluate((el) => ({
    before: Number(getComputedStyle(el, '::before').opacity),
    after: Number(getComputedStyle(el, '::after').opacity),
  }));
}
async function scrollTo(frame: Locator, x: number): Promise<void> {
  await frame.evaluate((el, left) => {
    el.scrollLeft = left;
  }, x);
  await frame.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
}
async function docOverflow(page: Page): Promise<{ scrollWidth: number; clientWidth: number }> {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
}

test('ST-07 画面の幅 1280・1024・768px の確認', async ({ page, loginAs, state }) => {
  test.setTimeout(420_000);
  // 前の実行の記録に追記して混ざらないよう、始めに消す（RVF-081）
  if (OUT !== undefined) rmSync(join(OUT, 'measure.jsonl'), { force: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAs(page, 'admin');
  const api = apiOf(page);
  const tag = uniq('ST07');
  const longProject = `${tag}-とても長いプロジェクト名の試験用データで表の省略を確かめるためのもの`;
  const p = await makeProject(api, state, longProject, ['memberA']);
  const a = await accountId(state, 'memberA');
  // 期限一覧用：長い名前の行を含め、期限切れ 30 件
  await sql(
    `INSERT INTO tasks (project_id, name, status_id, sort_key, progress, planned_end_date, planned_assignee_id, created_by, updated_by)
     SELECT $1::uuid, $2 || '-' || lpad(g::text, 3, '0') || CASE WHEN g % 5 = 0 THEN '-とても長いタスク名を試験用に付けて表の省略の表示を確かめる行' ELSE '' END,
            (SELECT id FROM statuses WHERE name = CASE WHEN g % 2 = 0 THEN '対応中' ELSE '未対応' END AND deleted_at IS NULL LIMIT 1),
            'z' || lpad(g::text, 8, '0'), 0,
            (now() AT TIME ZONE 'Asia/Tokyo')::date - (1 + g % 20), $3::uuid,
            (SELECT id FROM users WHERE login_id = 'e2e-admin'), (SELECT id FROM users WHERE login_id = 'e2e-admin')
       FROM generate_series(1, 30) AS g`,
    [p.id, tag, a],
  );
  // かんばん用の数枚（各状態）
  for (const st of ['未対応', '対応中', '対応済み']) {
    await makeTask(api, p.id, {
      name: `${tag}-カード-${st}`,
      status: st,
      plannedEndDate: jst(3),
      plannedAssigneeId: a,
    });
  }
  // 「アーカイブ中」のかんばん（UI-011）用の別プロジェクト
  const arch = await makeProject(api, state, `${tag}-アーカイブ用`, ['memberA']);
  await makeTask(api, arch.id, { name: `${tag}-アーカイブ中のカード`, status: '対応中' });
  await sql(`UPDATE projects SET is_archived = true, archived_at = now() WHERE id = $1::uuid`, [
    arch.id,
  ]);

  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w, height: 900 });

    // ---------------- ダッシュボード（UI-008・UI-004・UI-009・UI-013）
    await page.goto(`/?project=${p.id}`);
    await expect(page.getByRole('heading', { level: 1, name: 'ダッシュボード' })).toBeVisible();
    const frame = page.locator('.dash-due-scroll');
    await expect(frame.locator('tbody tr[data-task-id]').first()).toBeVisible();
    const section = page.locator('section[aria-labelledby="dash-due-title"]');

    const m = await frame.evaluate((el) => {
      const table = el.querySelector('table')!;
      const grid = el.parentElement?.parentElement;
      return {
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        tableWidth: Math.round(table.getBoundingClientRect().width * 10) / 10,
        gridCols: grid ? getComputedStyle(grid).gridTemplateColumns : null,
      };
    });
    rec(w, 'dash-frame', m);
    rec(w, 'dash-doc-overflow', await docOverflow(page));
    const maxLeft = m.scrollWidth - m.clientWidth;
    await scrollTo(frame, 0);
    rec(w, 'shadow-left', await opacities(frame));
    await section.screenshot({ path: join(OUT ?? '.', `7b前-ui008-左端-${w}.png`) });
    if (maxLeft > 0) {
      await scrollTo(frame, Math.floor(maxLeft / 2));
      rec(w, 'shadow-middle', await opacities(frame));
      await section.screenshot({ path: join(OUT ?? '.', `7b前-ui008-途中-${w}.png`) });
      await scrollTo(frame, maxLeft);
      rec(w, 'shadow-right', await opacities(frame));
      await section.screenshot({ path: join(OUT ?? '.', `7b前-ui008-右端-${w}.png`) });
      await scrollTo(frame, Math.min(6, maxLeft));
      rec(w, 'shadow-6px', await opacities(frame));
    }
    await scrollTo(frame, 0);

    // UI-004：長い行のセル。省略されているか・title・焦点で名札が出るか
    const longRow = frame
      .locator('tbody tr[data-task-id]', { hasText: 'とても長いタスク名' })
      .first();
    const cells = await longRow.evaluate((tr) =>
      [...tr.querySelectorAll('td')].map((td) => {
        const inner = td.querySelector<HTMLElement>('a, bdi, .status-badge');
        const probe = inner ?? td;
        return {
          title: td.getAttribute('title'),
          truncated:
            probe.scrollWidth > probe.clientWidth + 1 || td.scrollWidth > td.clientWidth + 1,
          width: Math.round(td.getBoundingClientRect().width),
        };
      }),
    );
    rec(w, 'ui004-cells', cells);
    const link = longRow.locator('a').first();
    // 名札（UI-004。data-testid="dash-cell-tip"）：焦点・マウスで、全文・位置・title を記録する
    const tipState = () =>
      page.evaluate(() => {
        const tip = document.querySelector('[data-testid="dash-cell-tip"]');
        const act = document.activeElement?.closest('td[data-tip]') ?? null;
        const cell = act ?? document.querySelector('td[data-tip]:hover');
        if (!tip) return { tip: 0, cellTip: cell?.getAttribute('data-tip') ?? null };
        const t = tip.getBoundingClientRect();
        const c = cell?.getBoundingClientRect();
        return {
          tip: 1,
          sameText: tip.textContent === (cell?.getAttribute('data-tip') ?? null),
          fits: tip.scrollWidth <= tip.clientWidth + 1,
          gapBelowOrAbove: c
            ? Math.min(Math.abs(t.top - c.bottom), Math.abs(t.bottom - c.top))
            : null,
          leftDiff: c ? Math.round((t.left - Math.max(4, c.left)) * 10) / 10 : null,
          insideViewport: t.left >= 0 && t.right <= document.documentElement.clientWidth,
          ariaHidden: tip.getAttribute('aria-hidden'),
          roleAttr: tip.getAttribute('role'),
        };
      });
    await link.focus();
    await page.waitForTimeout(700);
    rec(w, 'ui004-after-focus', {
      ...(await tipState()),
      mantineTooltip: await page.locator('.mantine-Tooltip-tooltip').count(),
      focusedHasTitleOnTd: await link.evaluate(
        (el) => el.closest('td')?.getAttribute('title') ?? null,
      ),
    });
    await section.screenshot({ path: join(OUT ?? '.', `7b前-ui004-焦点-${w}.png`) });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    rec(w, 'ui004-after-esc', await tipState());
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // マウス：名前のセル・プロジェクトのセル
    for (const [name, idx] of [
      ['name', 1],
      ['project', 2],
    ] as const) {
      const box = await longRow.locator('td').nth(idx).boundingBox();
      if (box) {
        await page.mouse.move(box.x - 30, box.y - 50);
        await page.mouse.move(box.x + 12, box.y + box.height / 2, { steps: 5 });
        await page.waitForTimeout(500);
        rec(w, `ui004-hover-${name}`, await tipState());
        await section.screenshot({ path: join(OUT ?? '.', `7b前-ui004-マウス-${name}-${w}.png`) });
      }
    }
    await page.mouse.move(2, 2);
    await page.waitForTimeout(300);
    rec(w, 'ui004-after-leave', await tipState());

    // UI-009：行数の読み上げ属性。UI-013：色見本の大きさ
    rec(
      w,
      'ui009-013',
      await frame.evaluate((el) => {
        const t = el.querySelector('table')!;
        const sw = [...el.querySelectorAll('.color-swatch')].map((s) => {
          const r = s.getBoundingClientRect();
          return `${Math.round(r.width * 10) / 10}x${Math.round(r.height * 10) / 10}`;
        });
        return {
          ariaRowcount: t.getAttribute('aria-rowcount'),
          ariaLabelledby: t.getAttribute('aria-labelledby'),
          tabindexOnFrame: el.getAttribute('tabindex'),
          swatchSizes: [...new Set(sw)],
        };
      }),
    );
    await page.screenshot({
      path: join(OUT ?? '.', `7b前-ダッシュボード-${w}.png`),
      fullPage: false,
    });

    // ---------------- かんばん（UI-010・011・012）
    await page.goto(`/kanban?project=${p.id}`);
    await expect(page.locator('.kanban-actions').first()).toBeVisible();
    const kb = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('.kcard-btn')].map((b) => {
        const r = b.getBoundingClientRect();
        return {
          label: b.getAttribute('aria-label') ?? '',
          w: Math.round(r.width * 10) / 10,
          h: Math.round(r.height * 10) / 10,
        };
      });
      const acts = [...document.querySelectorAll('.kanban-actions')].map((a) => {
        const card = a.closest<HTMLElement>('[data-card-id], .kanban-card, article, li');
        const ar = a.getBoundingClientRect();
        const cr = card?.getBoundingClientRect();
        const kids = [...a.children].map((k) => k.getBoundingClientRect());
        return {
          rows: new Set(kids.map((k) => Math.round(k.top))).size,
          overflowX: cr
            ? Math.round((Math.max(...kids.map((k) => k.right)) - cr.right) * 10) / 10
            : null,
          actionsWidth: Math.round(ar.width),
        };
      });
      return {
        minBtnW: Math.min(...btns.map((b) => b.w)),
        minBtnH: Math.min(...btns.map((b) => b.h)),
        sampleBtns: btns.slice(0, 4),
        actions: acts.slice(0, 3),
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    rec(w, 'kanban', kb);
    await page.screenshot({ path: join(OUT ?? '.', `7b前-かんばん-${w}.png`) });

    // UI-011：アーカイブ中のカード（◀▶ の aria-describedby と理由の文）
    await page.goto(`/kanban?project=${arch.id}&archived=1`);
    const card = page.locator('.kanban-actions').first();
    await card.waitFor({ timeout: 8000 }).catch(() => undefined);
    await page.screenshot({ path: join(OUT ?? '.', `7b前-ui011-確認用-${w}.png`) });
    if ((await card.count()) > 0) {
      rec(
        w,
        'ui011',
        await page.evaluate(() => {
          const out: unknown[] = [];
          for (const b of document.querySelectorAll('.kanban-actions .kcard-btn')) {
            const id = b.getAttribute('aria-describedby');
            out.push({
              label: (b.getAttribute('aria-label') ?? '').replace(/『.*』/, '『…』'),
              disabled: (b as HTMLButtonElement).disabled,
              describedby: id !== null,
              reason: id ? (document.getElementById(id)?.textContent ?? null) : null,
            });
          }
          return out;
        }),
      );
      await page.screenshot({ path: join(OUT ?? '.', `7b前-ui011-アーカイブ-${w}.png`) });
    } else {
      rec(w, 'ui011', 'アーカイブ中のカードが出なかった');
    }

    // ---------------- 一覧・ガント・プロジェクト一覧（崩れ・横あふれ）
    for (const [name, url] of [
      ['一覧', `/tasks?project=${p.id}`],
      ['ガント', `/gantt?project=${p.id}`],
      ['プロジェクト', '/projects'],
    ] as const) {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      rec(w, `doc-overflow-${name}`, await docOverflow(page));
      await page.screenshot({ path: join(OUT ?? '.', `7b前-${name}-${w}.png`) });
    }
  }
});
