/**
 * 工程F：かんばんの実ブラウザの確認
 * TC-231 ポインターのドラッグ（6px で開始・列の間／列内の位置・ドラッグ中の見た目・Esc で取り消し）
 * TC-232 6〜10 列の自動スクロール・列内の縦スクロール
 * TC-233 キーボード操作（← → ↑ ↓・置いた後の焦点・読み上げ用の通知の文）
 * TC-236 スマートフォン 375px・タッチ（ドラッグが起きない・スナップのスクロール・カード行の続きの読み込み）
 * 各 TC は自分のプロジェクトを作る。TC-232 は一時の状態を追加し、終了時に削除する。
 */
import type { Locator, Page } from '@playwright/test';
import { apiOf } from '../support/api.js';
import { bulkTasks, jst, makeProject, makeTask, uniq } from '../support/data.js';
import { sql } from '../support/db.js';
import { messages } from '../support/messages.js';
import { expect, test } from '../fixtures/index.js';

const t = messages.tasks;
const k = t.kanban;

function column(page: Page, status: string): Locator {
  return page
    .locator('section.kanban-col')
    .filter({ has: page.locator('h2', { hasText: status }) });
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

async function statusOf(id: string): Promise<string> {
  const rows = await sql(
    `SELECT s.name FROM tasks t JOIN statuses s ON s.id = t.status_id WHERE t.id = $1`,
    [id],
  );
  return String(rows[0]?.['name']);
}

async function seed(
  page: Page,
  state: Parameters<typeof makeProject>[1],
  tag: string,
): Promise<{ id: string; name: string; ids: Record<string, string> }> {
  const api = apiOf(page);
  const p = await makeProject(api, state, `${tag}ドラッグPJ`, ['memberA']);
  const ids: Record<string, string> = {};
  for (const [n, status] of [
    ['P1', '未対応'],
    ['P2', '未対応'],
    ['P3', '未対応'],
    ['Q1', '対応中'],
    ['Q2', '対応中'],
  ] as const) {
    ids[n] = (
      await makeTask(api, p.id, { name: `${tag}-${n}`, status, plannedEndDate: jst(10) })
    ).id;
  }
  return { ...p, ids };
}

const card = (page: Page, id: string) => page.locator(`li[data-card-id="${id}"]`);

test.describe('[TC-231] かんばんのポインターのドラッグ', () => {
  test('[TC-231] 6px で開始・クリックはドラッグにならない・列内の位置（上半分は前・下半分は後）・見た目・Esc で取り消し', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 1500 });
    await loginAs(page, 'admin');
    const tag = uniq('F');
    const p = await seed(page, state, tag);
    const id = (n: string) => p.ids[n] ?? '';
    await page.goto(`/kanban?project=${p.id}`);
    await expect(page.locator('li[data-card-id]')).toHaveCount(5);
    const overlay = page.locator('.card-overlay');

    // 1) 5px の動きではドラッグにならない。7px 以上で始まる（見た目：重ねの札・元のカードの薄い表示）
    const box = (await card(page, id('P1')).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + 10;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 5, y, { steps: 3 });
    await expect(overlay).toHaveCount(0);
    await page.mouse.up();
    expect(await statusOf(id('P1'))).toBe('未対応');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 8, y, { steps: 4 });
    await expect(overlay).toHaveCount(1);
    await expect(card(page, id('P1'))).toHaveClass(/card-dragging/);
    // 列の上に来ると列が強調される
    const colBox = (await column(page, '対応中').boundingBox())!;
    await page.mouse.move(colBox.x + colBox.width / 2, colBox.y + colBox.height - 8, { steps: 15 });
    console.log('[TC-231] 列の上のクラス', await column(page, '対応中').getAttribute('class'));

    // 2) Esc で取り消す：元の列に残り、DB も変わらない。重ねの札は消える
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(overlay).toHaveCount(0);
    await expect(column(page, '未対応').locator(`li[data-card-id="${id('P1')}"]`)).toBeVisible();
    expect(await statusOf(id('P1'))).toBe('未対応');

    // 3) ◀▶・編集・⋮ のクリックはドラッグにならない（▶は 1 列だけ進む。重ねの札は出ない）
    await card(page, id('P2'))
      .getByRole('button', { name: k.forward(`${tag}-P2`, '対応中') })
      .click();
    await expect.poll(() => statusOf(id('P2')), { timeout: 15_000 }).toBe('対応中');
    await expect(overlay).toHaveCount(0);
    await card(page, id('P3'))
      .getByRole('button', { name: k.more(`${tag}-P3`) })
      .click();
    await expect(page.getByRole('menuitem', { name: k.pickStatus })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    expect(await statusOf(id('P3'))).toBe('未対応');

    // 4) 列内の位置：対応中は [Q1, Q2, P2(▶で末尾)]。P1 を Q2 の上半分へ → Q2 の前、P3 を Q2 の下半分へ → Q2 の後
    await expect.poll(() => columnOrder(page, '対応中')).toEqual([id('Q1'), id('Q2'), id('P2')]);
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    const drag = async (from: string, to: string, half: 'upper' | 'lower') => {
      const a = (await card(page, from).boundingBox())!;
      const b = (await card(page, to).boundingBox())!;
      await page.mouse.move(a.x + a.width / 2, a.y + 10);
      await page.mouse.down();
      await page.mouse.move(a.x + a.width / 2 + 12, a.y + 24, { steps: 6 });
      // 行き先は「つかんだカードの上端」が相手の中心より上か下かで決まる（設計 7.7.5）。つかんだ位置はカードの上端から 10px
      const ty = b.y + b.height * (half === 'upper' ? 0.2 : 0.8) + 10;
      await page.mouse.move(b.x + b.width / 2, ty, { steps: 25 });
      await page.mouse.up();
    };
    await drag(id('P1'), id('Q2'), 'upper');
    await expect
      .poll(() => columnOrder(page, '対応中'), { timeout: 15_000 })
      .toEqual([id('Q1'), id('P1'), id('Q2'), id('P2')]);
    await drag(id('P3'), id('Q2'), 'lower');
    await expect
      .poll(() => columnOrder(page, '対応中'), { timeout: 15_000 })
      .toEqual([id('Q1'), id('P1'), id('Q2'), id('P3'), id('P2')]);
    // 再読み込みでも同じ並び
    await page.reload();
    await expect(page.locator('li[data-card-id]')).toHaveCount(5);
    expect(await columnOrder(page, '対応中')).toEqual([
      id('Q1'),
      id('P1'),
      id('Q2'),
      id('P3'),
      id('P2'),
    ]);
  });
});

test.describe('[TC-232] 6〜10 列の自動スクロール', () => {
  test('[TC-232] 8 列：ドラッグ中の自動の横スクロールで画面外の列へ置ける。列内の縦スクロール', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(240_000);
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('G');
    const added: string[] = [];
    try {
      for (const n of ['A', 'B', 'C']) {
        const s = await api.ok<{ id: string; version: number }>('POST', '/settings/statuses', {
          name: `E2E列${tag}${n}`,
        });
        added.push(s.id);
      }
      const p = await makeProject(api, state, `${tag}列PJ`, ['memberA']);
      const first = await makeTask(api, p.id, { name: `${tag}-移動`, status: '未対応' });
      for (let i = 0; i < 14; i++) {
        await makeTask(api, p.id, { name: `${tag}-多${i}`, status: '対応中' });
      }
      await page.goto(`/kanban?project=${p.id}`);
      await expect(page.locator('section.kanban-col')).toHaveCount(8);
      const board = page.locator('.kanban-board');
      const sizes = await board.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
      expect(sizes.sw).toBeGreaterThan(sizes.cw); // 横にあふれている

      // 列内の縦スクロール：多数のカードの列で、列内を縦に動かせる（動かせない設計なら、ページ側で動く）
      const many = column(page, '対応中');
      const vs = await many.locator('ul.kanban-cards').evaluate((el) => ({
        sh: el.scrollHeight,
        ch: el.clientHeight,
        oy: getComputedStyle(el).overflowY,
      }));
      console.log('[TC-232] 列の縦', JSON.stringify(vs));

      // ドラッグ：最後の列（画面の外）へ。右端に置いて待つと自動で横に動く
      const lastCol = page.locator('section.kanban-col').last();
      const src = (await card(page, first.id).boundingBox())!;
      const vp = page.viewportSize()!;
      await page.mouse.move(src.x + src.width / 2, src.y + 10);
      await page.mouse.down();
      await page.mouse.move(src.x + src.width / 2 + 12, src.y + 24, { steps: 6 });
      await page.mouse.move(vp.width - 6, src.y + 40, { steps: 25 });
      await expect
        .poll(() => board.evaluate((el) => el.scrollLeft), { timeout: 15_000 })
        .toBeGreaterThan(50);
      for (let i = 0; i < 40; i++) {
        const done = await board.evaluate(
          (el) => el.scrollLeft + el.clientWidth >= el.scrollWidth - 2,
        );
        if (done) break;
        await page.waitForTimeout(150);
      }
      const lb = (await lastCol.boundingBox())!;
      await page.mouse.move(lb.x + lb.width / 2, lb.y + 120, { steps: 10 });
      await page.mouse.up();
      const lastName = ((await lastCol.locator('h2 bdi').textContent()) ?? '').trim();
      await expect.poll(() => statusOf(first.id), { timeout: 15_000 }).toBe(lastName);
    } finally {
      for (const sid of added) {
        const cur = await api.ok<{ statuses: { id: string; version: number }[] }>(
          'GET',
          '/settings',
        );
        const s = cur.statuses.find((x) => x.id === sid);
        if (s !== undefined)
          await api.call('DELETE', `/settings/statuses/${s.id}?version=${s.version}`);
      }
    }
  });
});

test.describe('[TC-233] かんばんのキーボード操作', () => {
  test('[TC-233] Space でつかむ・← →で列・↑ ↓で順番・Space で置く・Esc で取り消し。置いた後の焦点', async ({
    page,
    loginAs,
    state,
  }) => {
    test.setTimeout(180_000);
    await loginAs(page, 'admin');
    const tag = uniq('H');
    const p = await seed(page, state, tag);
    const id = (n: string) => p.ids[n] ?? '';
    await page.goto(`/kanban?project=${p.id}`);
    await expect(page.locator('li[data-card-id]')).toHaveCount(5);
    const live = page.locator('[id^="DndLiveRegion"]');
    const spoken = async () => ((await live.first().textContent()) ?? '').trim();

    // つかむ（案内が出る）→ → で対応中の列へ → ↓ で 2 番目 → Space で置く
    await card(page, id('P1')).focus();
    await page.keyboard.press('Space');
    await expect.poll(spoken).toContain(`${tag}-P1`);
    await expect.poll(spoken).toContain('つかみました');
    await page.keyboard.press('ArrowRight');
    await expect.poll(spoken).toContain('対応中');
    console.log('[TC-233] → の後', await spoken());
    await page.keyboard.press('ArrowDown');
    await expect.poll(spoken).toContain('2番目');
    console.log('[TC-233] ↓ の後', await spoken());
    await page.keyboard.press('Space');
    await expect.poll(spoken).toContain('置きました');
    await expect.poll(() => statusOf(id('P1')), { timeout: 15_000 }).toBe('対応中');
    const order = await columnOrder(page, '対応中');
    console.log(
      '[TC-233] 対応中の並び',
      JSON.stringify(order.map((x) => Object.keys(p.ids).find((n) => p.ids[n] === x))),
    );
    expect(order.indexOf(id('P1'))).toBe(1); // → で対応中の列、↓ で 2 番目（Q1 の次）
    // 置いた後の焦点：移動したカード（またはその中）にある
    const focusInfo = await page.evaluate((cardId) => {
      const a = document.activeElement;
      return {
        tag: a?.tagName.toLowerCase() ?? 'null',
        inCard: a?.closest(`li[data-card-id="${cardId}"]`) !== null,
        label: a?.getAttribute('aria-label') ?? '',
      };
    }, id('P1'));
    console.log('[TC-233] 置いた後の焦点', JSON.stringify(focusInfo));
    expect(focusInfo.inCard).toBe(true);

    // Esc で取り消し：動かしても元へ戻り、DB も変わらない
    await card(page, id('P2')).focus();
    await page.keyboard.press('Space');
    await expect.poll(spoken).toContain('つかみました');
    await page.keyboard.press('ArrowRight');
    // Esc は、キーボードの操作が受け付けられるまで押し直す
    await expect(async () => {
      await page.keyboard.press('Escape');
      expect(await spoken()).toContain('取り消しました');
    }).toPass({ timeout: 15_000 });
    await expect(column(page, '未対応').locator(`li[data-card-id="${id('P2')}"]`)).toBeVisible();
    expect(await statusOf(id('P2'))).toBe('未対応');
  });
});

/** CDP でタッチ操作（指で触れて動かす）。 */
async function touchDrag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: { x: number; y: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  await send('touchStart', [from]);
  for (let i = 1; i <= 20; i++) {
    await send('touchMove', [
      { x: from.x + ((to.x - from.x) * i) / 20, y: from.y + ((to.y - from.y) * i) / 20 },
    ]);
    await page.waitForTimeout(16);
  }
  await send('touchEnd', []);
  await cdp.detach();
}

test.describe('[TC-236] スマートフォン 375px・タッチ', () => {
  test('[TC-236] ドラッグは起きない・列のスナップのスクロール・カード行の続きの読み込み', async ({
    page,
    browser,
    baseURL,
    loginAs,
    state,
  }) => {
    test.setTimeout(300_000);
    await loginAs(page, 'admin');
    const api = apiOf(page);
    const tag = uniq('T');
    const p = await makeProject(api, state, `${tag}スマホPJ`, ['memberA']);
    const moving = await makeTask(api, p.id, { name: `${tag}-A`, status: '未対応' });
    await makeTask(api, p.id, { name: `${tag}-B`, status: '対応中' });
    const bulk = await makeProject(api, state, `${tag}スマホ大量PJ`, ['memberA']);
    await bulkTasks(bulk.id, `${tag}-多`, 1010);

    const ctx = await browser.newContext({
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      isMobile: true,
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
      ...(baseURL === undefined ? {} : { baseURL }),
    });
    const m = await ctx.newPage();
    await loginAs(m, 'memberA', { reuse: false });
    await m.goto(`/kanban?project=${p.id}`);
    const c = m.locator(`li[data-card-id="${moving.id}"]`);
    await expect(c).toBeVisible();
    // ドラッグ用の属性が付かず、触れて動かしても状態は変わらない
    await expect(c).not.toHaveAttribute('aria-roledescription', /.+/);
    const b = (await c.boundingBox())!;
    await touchDrag(m, { x: b.x + 40, y: b.y + 20 }, { x: b.x + 250, y: b.y + 60 });
    await m.waitForTimeout(800);
    expect(await statusOf(moving.id)).toBe('未対応');
    await expect(m.locator('.card-overlay')).toHaveCount(0);

    // スナップ：列の幅ごとに止まる
    const board = m.locator('.kanban-board');
    const snap = await board.evaluate((el) => getComputedStyle(el).scrollSnapType);
    console.log('[TC-236] scroll-snap-type', snap);
    expect(snap).not.toBe('none');
    await board.evaluate((el) => el.scrollTo({ left: el.clientWidth * 1.4, behavior: 'instant' }));
    await m.waitForTimeout(800);
    const aligned = await m.evaluate(() => {
      const bd = document.querySelector('.kanban-board')!.getBoundingClientRect();
      return [...document.querySelectorAll('section.kanban-col')]
        .map((e) => Math.abs(e.getBoundingClientRect().left - bd.left))
        .reduce((a, v) => Math.min(a, v), 9999);
    });
    console.log('[TC-236] スナップ後の最も近い列の左端のずれ(px)', aligned);
    expect(aligned).toBeLessThanOrEqual(24);

    // カード行（一覧）：末尾まで進むと続きが読み込まれる
    await m.goto(`/tasks?project=${bulk.id}`);
    const footer = m.getByText(/^表示 [\d,]+ \/ [\d,]+ 件$/);
    const shown = async (): Promise<number> => {
      const text = (await footer.textContent()) ?? '';
      return Number((/表示 ([\d,]+)/.exec(text)?.[1] ?? '').replace(/,/g, ''));
    };
    await expect(footer).toBeVisible({ timeout: 60_000 }); // 1,010 件のカード行の初回の描画
    const first = await shown();
    expect(first).toBeLessThan(1010);
    for (let i = 0; i < 20; i++) {
      await m.mouse.wheel(0, 3000);
      await m.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await m.waitForTimeout(400);
      if ((await shown()) >= 1010) break;
    }
    expect(await shown()).toBeGreaterThanOrEqual(1010);
    await ctx.close();
  });
});
