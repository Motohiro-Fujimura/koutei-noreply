import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { ProjectListItem, Role } from '../shared';
import {
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

const m = messages.projects.list;

function project(over: Partial<ProjectListItem> = {}): ProjectListItem {
  return {
    id: 'p1',
    name: '基幹システム更新',
    category: { id: 'c1', name: '新規開発' },
    description: null,
    startDate: '2026-04-01',
    endDate: '2026-12-28',
    isArchived: false,
    archivedAt: null,
    createdAt: '2026-04-01T09:00:00+09:00',
    updatedAt: '2026-04-01T09:00:00+09:00',
    lastUpdatedBy: null,
    version: 1,
    memberCount: 8,
    taskCount: 25,
    progressPercent: 40,
    ...over,
  };
}

const ACTIVE = [
  project(),
  project({
    id: 'p3',
    name: '営業支援ツール',
    category: { id: 'c3', name: '改善提案' },
    startDate: null,
    endDate: null,
    progressPercent: null,
    memberCount: 2,
    taskCount: 0,
  }),
  project({ id: 'p4', name: '社内ポータル', progressPercent: 90, startDate: '2026-01-05' }),
];
const ARCHIVED = project({
  id: 'p2',
  name: '旧システム保守',
  category: { id: 'c2', name: '保守運用' },
  startDate: null,
  endDate: null,
  isArchived: true,
  progressPercent: 75,
  memberCount: 3,
  taskCount: 12,
});

function setup(role: Role = 'admin', routes: Record<string, ApiHandler> = {}) {
  const api = stubApi({
    'GET /auth/session': () => makeSession(role),
    'GET /projects': () => ({ items: ACTIVE }),
    ...routes,
  });
  const utils = renderApp('/projects');
  return { api, ...utils, user: userEvent.setup() };
}

const urls = (api: ReturnType<typeof stubApi>) =>
  api.fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/projects'));

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

describe('SCR-10 プロジェクト一覧', () => {
  it('管理者：列・期間の表記・進捗率・作成ボタン。名前は SCR-11 へのリンク', async () => {
    setup();
    expect(await screen.findByRole('heading', { level: 1, name: m.title })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: m.tableLabel });
    for (const col of Object.values(m.col)) {
      expect(
        within(table).getByRole('columnheader', { name: new RegExp(col) }),
      ).toBeInTheDocument();
    }
    const row = within(table).getByRole('row', { name: /基幹システム更新/ });
    expect(row).toHaveTextContent('2026/04/01〜12/28');
    expect(row).toHaveTextContent('40%');
    expect(within(row).getByRole('link', { name: '基幹システム更新' })).toHaveAttribute(
      'href',
      '/projects/p1',
    );
    expect(within(table).getByRole('row', { name: /営業支援ツール/ })).toHaveTextContent(m.none);
    // 名前・区分は <bdi> で囲む（双方向の制御文字を隔離。SEC-069）
    expect(row.querySelectorAll('bdi').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('link', { name: m.create })).toHaveAttribute('href', '/projects/new');
  });

  it('既定はアーカイブを除く。［アーカイブを含む］で含め、「アーカイブ」の文字を出す（URL に archived=1）', async () => {
    const { api, user: u, router } = setup();
    await screen.findByRole('table');
    expect(urls(api).some((x) => x.includes('includeArchived'))).toBe(false);
    expect(screen.queryByText(m.archivedBadge)).not.toBeInTheDocument();

    vi.unstubAllGlobals();
    const api2 = stubApi({
      'GET /auth/session': () => makeSession('admin'),
      'GET /projects': () => ({ items: [...ACTIVE, ARCHIVED] }),
    });
    await u.click(screen.getByRole('checkbox', { name: m.includeArchived }));
    expect(await screen.findByText(m.archivedBadge)).toBeInTheDocument();
    expect(router.state.location.search).toBe('?archived=1');
    expect(urls(api2).some((x) => x.includes('includeArchived=true'))).toBe(true);
  });

  it('並べ替え：1回で昇順・2回で降順・3回で既定。空の値は常に末尾（aria-sort）', async () => {
    const { user: u } = setup();
    const table = await screen.findByRole('table');
    const header = () =>
      within(table).getByRole('columnheader', { name: new RegExp(m.col.progress) });
    const names = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((r) => within(r).getAllByRole('link')[0]?.textContent);
    const button = () => within(header()).getByRole('button');

    await u.click(button());
    expect(header()).toHaveAttribute('aria-sort', 'ascending');
    expect(names()).toEqual(['基幹システム更新', '社内ポータル', '営業支援ツール']);
    await u.click(button());
    expect(header()).toHaveAttribute('aria-sort', 'descending');
    expect(names()).toEqual(['社内ポータル', '基幹システム更新', '営業支援ツール']);
    await u.click(button());
    expect(header()).toHaveAttribute('aria-sort', 'none');
    expect(names()).toEqual(['基幹システム更新', '営業支援ツール', '社内ポータル']);
  });

  it('担当者：作成ボタンなし。空のときは追加を依頼する文言', async () => {
    setup('member', { 'GET /projects': () => ({ items: [] }) });
    expect(await screen.findByText(m.emptyOther)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: m.create })).not.toBeInTheDocument();
  });

  it('管理者：空のときは「プロジェクトがありません。」と作成ボタン', async () => {
    setup('admin', { 'GET /projects': () => ({ items: [] }) });
    expect(await screen.findByText(m.emptyAdmin)).toBeInTheDocument();
    // 見出しの横と、空の表示の行動のボタン
    expect(screen.getAllByRole('link', { name: m.create })).toHaveLength(2);
  });

  it('読み込み中は骨組み（aria-busy）', async () => {
    setup('admin', { 'GET /projects': () => new Promise<Response>(() => undefined) });
    expect(await screen.findByRole('status', { name: m.loading })).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('取得の失敗：エラーのカード・要求 ID・［再読み込み］で回復する', async () => {
    let n = 0;
    const { user: u } = setup('admin', {
      'GET /projects': () =>
        ++n <= 2
          ? problemResponse(500, 'INTERNAL_ERROR', { requestId: 'rq-10' })
          : { items: ACTIVE },
    });
    expect(await screen.findByText(m.loadFailed)).toBeInTheDocument();
    expect(screen.getByText('rq-10')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: messages.common.reload }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('スマートフォン：表をやめてカード行にし、［作成］は出さない', async () => {
    setPhone(true);
    setup('admin', { 'GET /projects': () => ({ items: [...ACTIVE, ARCHIVED] }) });
    const list = await screen.findByRole('list', { name: m.tableLabel });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: m.create })).not.toBeInTheDocument();
    expect(within(list).getByText(m.archivedBadge)).toBeInTheDocument();
  });
});
