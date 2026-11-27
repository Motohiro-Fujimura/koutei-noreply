import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { messages } from '../messages';
import { baseRoutes, kanbanBody } from '../test/taskFixtures';
import { renderApp, stubApi } from '../test/helpers';

const m = messages.tasks.kanban;

// [TC-026] かんばんの 1 列に 41 枚（旧 40 件の上限をなくした。REQ-026）。
// v0.19（K1・ADR-012）：31 枚以上の列は仮想化し、見える範囲と前後だけを描く（件数・位置は aria-setsize で伝える）
describe('SCR-07 かんばん：41 枚', () => {
  afterEach(cleanup);

  it('未対応 41 枚・対応中 3 枚・対応済み 0 枚：見出しの件数 41/3/0、41 枚の列は仮想化（一部だけ描画・全件の枚数と位置を伝える）、3 枚の列は全部描画、0 枚の列は「タスクなし」', async () => {
    const body = kanbanBody();
    const proto = body.columns[0]?.cards[0];
    if (!proto) throw new Error('fixture');
    const many = (n: number, p: string) =>
      Array.from({ length: n }, (_, i) => ({ ...proto, id: `${p}${i + 1}`, name: `${p}${i + 1}` }));
    body.columns[0] = { ...body.columns[0]!, count: 41, cards: many(41, '未') };
    body.columns[1] = { ...body.columns[1]!, count: 3, cards: many(3, '対') };
    body.columns[2] = { ...body.columns[2]!, count: 0, cards: [] };
    stubApi({
      ...baseRoutes('member'),
      'GET /views/kanban': () => body,
      'GET /tasks': () => ({
        items: [],
        total: 44,
        limit: 1,
        offset: 0,
        cursor: 1,
        today: '2026-11-14',
        dueSoonDays: 3,
      }),
    });
    renderApp('/kanban');
    const first = await screen.findByRole(
      'region',
      { name: m.columnLabel('未対応', 41) },
      { timeout: 30_000 },
    );
    expect(first).toHaveAttribute('data-card-count', '41');
    const drawn = within(first).getAllByRole('listitem');
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.length).toBeLessThan(41);
    expect(drawn[0]).toHaveAttribute('aria-setsize', '41');
    expect(drawn[0]).toHaveAttribute('aria-posinset', '1');
    expect(within(first).queryByLabelText(/、未41、/)).toBeNull();
    const second = screen.getByRole('region', { name: m.columnLabel('対応中', 3) });
    expect(within(second).getAllByRole('listitem')).toHaveLength(3);
    const third = screen.getByRole('region', { name: m.columnLabel('対応済み', 0) });
    expect(within(third).getByText(m.columnEmpty)).toBeInTheDocument();
  }, 60_000);
});

describe('SCR-07 かんばん：30 枚の列は全部描く', () => {
  afterEach(cleanup);

  it('30 枚ちょうどの列は 30 枚すべて描画し、各カードに枚数と位置が付く', async () => {
    const body = kanbanBody();
    const proto = body.columns[0]?.cards[0];
    if (!proto) throw new Error('fixture');
    body.columns[0] = {
      ...body.columns[0]!,
      count: 30,
      cards: Array.from({ length: 30 }, (_, i) => ({
        ...proto,
        id: `n${i + 1}`,
        name: `n${i + 1}`,
      })),
    };
    stubApi({
      ...baseRoutes('member'),
      'GET /views/kanban': () => body,
      'GET /tasks': () => ({
        items: [],
        total: 33,
        limit: 1,
        offset: 0,
        cursor: 1,
        today: '2026-11-14',
        dueSoonDays: 3,
      }),
    });
    renderApp('/kanban');
    const col = await screen.findByRole(
      'region',
      { name: m.columnLabel('未対応', 30) },
      { timeout: 30_000 },
    );
    const items = within(col).getAllByRole('listitem');
    expect(items).toHaveLength(30);
    expect(items[29]).toHaveAttribute('aria-posinset', '30');
    expect(items[29]).toHaveAttribute('aria-setsize', '30');
  }, 60_000);
});

describe('SCR-07 かんばん：31 枚の境', () => {
  afterEach(cleanup);

  it('31 枚の列は仮想化して一部だけ描き、列の見出し・data-card-count・aria-setsize は 31 のまま', async () => {
    const body = kanbanBody();
    const proto = body.columns[0]?.cards[0];
    if (!proto) throw new Error('fixture');
    body.columns[0] = {
      ...body.columns[0]!,
      count: 31,
      cards: Array.from({ length: 31 }, (_, i) => ({
        ...proto,
        id: `b${i + 1}`,
        name: `b${i + 1}`,
      })),
    };
    stubApi({
      ...baseRoutes('member'),
      'GET /views/kanban': () => body,
      'GET /tasks': () => ({
        items: [],
        total: 34,
        limit: 1,
        offset: 0,
        cursor: 1,
        today: '2026-11-14',
        dueSoonDays: 3,
      }),
    });
    renderApp('/kanban');
    const col = await screen.findByRole(
      'region',
      { name: m.columnLabel('未対応', 31) },
      { timeout: 30_000 },
    );
    expect(col).toHaveAttribute('data-card-count', '31');
    const items = within(col).getAllByRole('listitem');
    expect(items.length).toBeLessThan(31);
    expect(items[0]).toHaveAttribute('aria-setsize', '31');
  }, 60_000);
});
