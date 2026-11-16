import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardResponse, DashboardTask } from '../features/dashboard/types';
import { sortProjects, sumStatusCounts } from '../features/dashboard/format';
import { messages } from '../messages';
import type { Role } from '../shared';
import { baseRoutes, PID, S1, S2, S3, S4, U1 } from '../test/taskFixtures';
import { problemResponse, renderApp, setPhone, stubApi, type ApiHandler } from '../test/helpers';

const m = messages.dashboard;
const P2 = '3f6c1e0a-5b7d-4c2e-9a41-0d8b6e2f7a20';

const dueTask = (id: string, name: string, end: string, over: Partial<DashboardTask> = {}) =>
  ({
    id,
    project: { id: PID, name: '基幹システム更新' },
    name,
    plannedEndDate: end,
    status: { id: S2, name: '対応中', isDone: false },
    plannedAssignee: { id: U1, displayName: '担当者A' },
    actualAssignee: null,
    ...over,
  }) satisfies DashboardTask;

function body(over: Partial<DashboardResponse> = {}): DashboardResponse {
  const counts = (a: number, b: number, c: number, d: number) => [
    { statusId: S1, statusName: '未対応', count: a },
    { statusId: S2, statusName: '対応中', count: b },
    { statusId: S3, statusName: '対応済み', count: c },
    { statusId: S4, statusName: '完了', count: d },
  ];
  return {
    cursor: 20,
    today: '2026-11-14',
    dueSoonDays: 3,
    overdue: {
      count: 2,
      items: [
        dueTask('t1', '超過の大きい作業', '2026-11-01'),
        dueTask('t2', '少し遅れた作業', '2026-11-12'),
      ],
    },
    dueSoon: { count: 1, items: [dueTask('t3', 'もうすぐの作業', '2026-11-16')] },
    projects: [
      {
        id: PID,
        name: '基幹システム更新',
        category: { id: 'c1', name: '新規開発' },
        taskCount: 25,
        progressPercent: 40,
        overdueCount: 2,
        statusCounts: counts(5, 8, 2, 10),
      },
      {
        id: P2,
        name: '保守運用A',
        category: { id: 'c2', name: '保守運用' },
        taskCount: 0,
        progressPercent: null,
        overdueCount: 0,
        statusCounts: counts(0, 0, 0, 0),
      },
    ],
    ...over,
  };
}

function setup(role: Role, dashboard: ApiHandler | DashboardResponse = body(), path = '/') {
  const api = stubApi({
    ...baseRoutes(role),
    'GET /views/dashboard': typeof dashboard === 'function' ? dashboard : () => dashboard,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}

const ready = () => screen.findByRole('heading', { level: 1, name: m.title });

beforeEach(() => setPhone(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-05 ダッシュボード', () => {
  it('期限切れ・期限間近の件数と、状態別の件数、一覧、プロジェクトごとの進み具合を出す', async () => {
    setup('member');
    await ready();
    const overdue = await screen.findByRole('region', { name: m.overdue.title });
    expect(within(overdue).getByText(m.overdue.count(2))).toBeInTheDocument();
    const soon = screen.getByRole('region', { name: m.soon.title(3) });
    expect(within(soon).getByText(m.soon.count(1))).toBeInTheDocument();
    expect(within(soon).getByRole('heading', { name: new RegExp('3日以内') })).toBeInTheDocument();

    // 状態別（全体）：プロジェクトの合算。完了扱いには「✓」
    const status = screen.getByRole('region', { name: m.statusCounts.title });
    expect(within(status).getByText('5')).toBeInTheDocument(); // 未対応 5+0
    expect(within(status).getByText('10')).toBeInTheDocument(); // 完了 10+0
    expect(await within(status).findByText('✓')).toBeInTheDocument();

    // 件数＝一覧の行数。期限切れ（超過の大きい順）→期限間近
    expect(screen.getByRole('heading', { name: m.dueList.title(3) })).toBeInTheDocument();
    const rows = within(screen.getByRole('region', { name: m.dueList.title(3) })).getAllByRole(
      'row',
    );
    expect(rows).toHaveLength(1 + 3);
    expect(rows[1]).toHaveTextContent('超過の大きい作業');
    expect(rows[1]).toHaveTextContent('期限切れ（13日超過）');
    expect(rows[2]).toHaveTextContent('少し遅れた作業');
    expect(rows[3]).toHaveTextContent('もうすぐの作業');
    expect(rows[3]).toHaveTextContent('期限間近（あと2日）');

    // プロジェクト：進捗率は数字つき、0 件は「—（タスクがありません）」、期限切れの印
    const projects = screen.getByRole('region', { name: m.projects.title });
    expect(within(projects).getByText('40%')).toBeInTheDocument();
    expect(within(projects).getByText(m.projects.taskCount(25))).toBeInTheDocument();
    expect(within(projects).getByText(m.projects.overdue(2))).toBeInTheDocument();
    expect(within(projects).getByText(new RegExp('—（タスクがありません）'))).toBeInTheDocument();
    expect(within(projects).getByText(m.projects.category('新規開発'))).toBeInTheDocument();
  });

  it('「一覧で見る」は、期限の絞り込みと、コンテキストバーの条件を引き継いで SCR-06 を開く', async () => {
    const { router } = setup('member', body(), `/?project=${PID}&me=1`);
    await ready();
    const overdue = await screen.findByRole('region', { name: m.overdue.title });
    const link = within(overdue).getByRole('link', { name: m.overdue.link });
    expect(link).toHaveAttribute('href', `/tasks?project=${PID}&me=1&due=overdue`);
    expect(router.state.location.pathname).toBe('/');
  });

  it('API へは projectId と mine だけを送る（アーカイブの指定などは 400 になるため送らない）', async () => {
    const { api } = setup('member', body(), `/?project=${PID}&me=1&archived=1`);
    await ready();
    await screen.findByRole('region', { name: m.overdue.title });
    const req = api.calls('GET', '/views/dashboard')[0];
    expect(req?.query.getAll('projectId')).toEqual([PID]);
    expect(req?.query.get('mine')).toBe('true');
    expect([...(req?.query.keys() ?? [])].sort()).toEqual(['mine', 'projectId']);
  });

  it('0 件のタイルは「0 件」と出し、一覧は「ありません」（✓ つき）', async () => {
    setup('member', body({ overdue: { count: 0, items: [] }, dueSoon: { count: 0, items: [] } }));
    await ready();
    const overdue = await screen.findByRole('region', { name: m.overdue.title });
    expect(within(overdue).getByText(m.overdue.count(0))).toBeInTheDocument();
    expect(await screen.findByText(m.dueList.empty)).toBeInTheDocument();
  });

  it('参加しているプロジェクトがないときの案内', async () => {
    setup(
      'viewer',
      body({ projects: [], overdue: { count: 0, items: [] }, dueSoon: { count: 0, items: [] } }),
    );
    expect(await screen.findByText(m.emptyNoProject)).toBeInTheDocument();
  });

  it('タスクが0件のとき、担当者には［＋新規タスク］を出し、閲覧者には出さない', async () => {
    const empty = body({
      overdue: { count: 0, items: [] },
      dueSoon: { count: 0, items: [] },
      projects: [{ ...body().projects[1]! }],
    });
    setup('member', empty);
    expect(await screen.findByText(m.emptyNoTask)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: m.create })).toBeInTheDocument();
    cleanup();
    setup('viewer', empty);
    expect(await screen.findByText(m.emptyNoTask)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: m.create })).not.toBeInTheDocument();
  });

  it('読み込みに失敗したら、再読み込みできる', async () => {
    let n = 0;
    const { user } = setup('member', () =>
      n++ < 2 ? problemResponse(500, 'INTERNAL_ERROR') : body(),
    );
    await ready();
    expect(await screen.findByRole('alert')).toHaveTextContent(m.loadFailed(m.title));
    await user.click(screen.getByRole('button', { name: messages.common.reload }));
    expect(await screen.findByRole('region', { name: m.overdue.title })).toBeInTheDocument();
  });

  it('プロジェクトの並び替え：名前順（既定）と進捗率の低い順', async () => {
    const { user } = setup('member');
    const projects = await screen.findByRole('region', { name: m.projects.title });
    const names = () =>
      within(projects)
        .getAllByRole('link')
        .map((a) => a.textContent);
    expect(names()).toEqual(['基幹システム更新', '保守運用A']);
    await user.selectOptions(within(projects).getByLabelText(m.projects.sort), 'progress');
    await waitFor(() => expect(names()).toEqual(['基幹システム更新', '保守運用A']));
  });

  it('タスク名は文字として出す（HTML として解釈しない）', async () => {
    const evil = '<img src=x onerror="window.__x=1">タスク';
    setup(
      'member',
      body({
        overdue: { count: 1, items: [dueTask('t9', evil, '2026-11-01')] },
        dueSoon: { count: 0, items: [] },
      }),
    );
    expect(await screen.findByText(evil)).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('一覧の行（タスク名）を押すと SCR-09 を開く', async () => {
    const { user, router } = setup('member');
    await user.click(await screen.findByRole('link', { name: m.dueList.open('超過の大きい作業') }));
    expect(router.state.location.pathname).toBe('/tasks/t1');
    expect((router.state.location.state as { background?: string }).background).toBe('dashboard');
  });
});

describe('SCR-05 セキュリティのお知らせ（DES-127。管理者だけ）', () => {
  const events = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      kind: i === 0 ? ('admin_promoted' as const) : ('mfa_enrolled' as const),
      targetUser: { id: `u${i}`, displayName: i === 0 ? '担当者B' : `管理者${i}` },
      actor: i === 0 ? { id: 'ua', displayName: '担当者A' } : null,
      occurredAt: `2026-11-14T10:${String(30 - i).padStart(2, '0')}:00+09:00`,
    }));

  it('管理者には、1件1行（操作者つき）で最大5件、［すべて表示］で残りを出す。閉じるボタンはない', async () => {
    const { user } = setup('admin', body({ securityEvents: events(7) }));
    const notice = await screen.findByRole('region', { name: m.security.title });
    expect(within(notice).getAllByRole('listitem')).toHaveLength(5);
    expect(
      within(notice).getByText('担当者B さんが管理者になりました（11/14 10:30、操作：担当者A）'),
    ).toBeInTheDocument();
    expect(within(notice).getByText(m.security.footer)).toBeInTheDocument();
    expect(within(notice).queryByRole('button', { name: /閉じる/ })).not.toBeInTheDocument();
    await user.click(within(notice).getByRole('button', { name: m.security.showAll }));
    expect(within(notice).getAllByRole('listitem')).toHaveLength(7);
  });

  it('管理者でも、件数が5件以下なら［すべて表示］は出さない', async () => {
    setup('admin', body({ securityEvents: events(2) }));
    const notice = await screen.findByRole('region', { name: m.security.title });
    expect(
      within(notice).queryByRole('button', { name: m.security.showAll }),
    ).not.toBeInTheDocument();
  });

  it('担当者・閲覧者には、応答にあっても出さない', async () => {
    setup('member', body({ securityEvents: events(2) }));
    await screen.findByRole('region', { name: m.overdue.title });
    expect(screen.queryByRole('region', { name: m.security.title })).not.toBeInTheDocument();
  });

  it('管理者の無効化・再有効化・パスワードの再設定の文言', () => {
    const t = m.security;
    expect(t.event('admin_deactivated', '管理者C', '11/15 09:10', t.by('担当者A'))).toBe(
      '管理者管理者C さんが無効化されました（11/15 09:10、操作：担当者A）',
    );
    expect(t.event('admin_reactivated', 'C', '11/15 09:20', '')).toContain('再び有効になりました');
    expect(t.event('admin_password_reset', 'C', '11/15 09:20', '')).toContain('パスワードが再設定');
    expect(t.event('unknown_kind', 'C', '11/15 09:20', '')).toContain('セキュリティ上の操作');
  });

  it('利用者名は文字として出す（HTML として解釈しない）', async () => {
    const evil = '<b onmouseover="x">悪い名前</b>';
    setup(
      'admin',
      body({
        securityEvents: [
          {
            kind: 'admin_created',
            targetUser: { id: 'u', displayName: evil },
            actor: null,
            occurredAt: '2026-11-14T10:00:00+09:00',
          },
        ],
      }),
    );
    const notice = await screen.findByRole('region', { name: m.security.title });
    expect(notice.textContent).toContain(evil);
    expect(notice.querySelector('b')).toBeNull();
  });
});

describe('ダッシュボードの純粋な関数', () => {
  const p = (
    id: string,
    name: string,
    progress: number | null,
    counts: [string, number][] = [],
  ) => ({
    id,
    name,
    category: { id: 'c0', name: '区分' },
    taskCount: 1,
    progressPercent: progress,
    overdueCount: 0,
    statusCounts: counts.map(([statusId, count]) => ({ statusId, statusName: statusId, count })),
  });
  it('状態別の件数はプロジェクトを合算し、最初に現れた順を保つ（0件も残す）', () => {
    const sum = sumStatusCounts([
      p('1', 'a', 10, [
        ['x', 2],
        ['y', 0],
      ]),
      p('2', 'b', 10, [
        ['x', 3],
        ['y', 1],
        ['z', 0],
      ]),
    ]);
    expect(sum.map((s) => [s.statusId, s.count])).toEqual([
      ['x', 5],
      ['y', 1],
      ['z', 0],
    ]);
  });
  it('並び：名前順、進捗率の低い順（タスクなしは末尾）', () => {
    const list = [p('1', 'いろは', 80), p('2', 'あいう', 20), p('3', 'かきく', null)];
    expect(sortProjects(list, 'name').map((x) => x.name)).toEqual(['あいう', 'いろは', 'かきく']);
    expect(sortProjects(list, 'progress').map((x) => x.name)).toEqual([
      'あいう',
      'いろは',
      'かきく',
    ]);
    expect(
      sortProjects([p('1', 'b', 50), p('2', 'a', 90), p('3', 'c', 10)], 'progress').map(
        (x) => x.name,
      ),
    ).toEqual(['c', 'b', 'a']);
  });
});
