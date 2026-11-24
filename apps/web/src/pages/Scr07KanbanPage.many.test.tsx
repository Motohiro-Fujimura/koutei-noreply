import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { messages } from '../messages';
import { baseRoutes, kanbanBody } from '../test/taskFixtures';
import { renderApp, stubApi } from '../test/helpers';

const m = messages.tasks.kanban;

// [TC-026] かんばんの 1 列に 41 枚（旧 40 件の上限をなくした。REQ-026）
describe('SCR-07 かんばん：41 枚', () => {
  afterEach(cleanup);

  it('未対応 41 枚・対応中 3 枚・対応済み 0 枚：見出しの件数 41/3/0、41 枚すべて描画、0 枚の列は「タスクなし」', async () => {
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
    expect(within(first).getAllByRole('listitem')).toHaveLength(41);
    const second = screen.getByRole('region', { name: m.columnLabel('対応中', 3) });
    expect(within(second).getAllByRole('listitem')).toHaveLength(3);
    const third = screen.getByRole('region', { name: m.columnLabel('対応済み', 0) });
    expect(within(third).getByText(m.columnEmpty)).toBeInTheDocument();
  }, 60_000);
});
