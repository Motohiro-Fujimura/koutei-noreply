import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GanttViewProps } from '../features/gantt/GanttView';
import type { GanttItem, GanttResponse } from '../features/gantt/types';
import type { SyncPlan } from '../features/sync/applySync';
import type { UseSyncPollOptions } from '../features/sync/useSyncPoll';
import { messages } from '../messages';
import type { Role } from '../shared';
import { baseRoutes, conflictBody, PID, S2, S4, TID, U1 } from '../test/taskFixtures';
import { problemResponse, renderApp, setPhone, stubApi, type ApiHandler } from '../test/helpers';

/**
 * SVAR React Gantt は jsdom で描画できない（実装メモ 5.5・設計 7.8.9）。部品の描画・ドラッグ・キーボード編集は
 * 実ブラウザ（`pnpm perf:gantt` と同じ入口の Playwright）で確かめ、ここでは部品へ渡す値と、画面側の処理
 * （保存・競合・要約のシート・日付未設定の欄・URL）を確かめる。
 */
const stub: { props: GanttViewProps | null } = { props: null };
vi.mock('../features/gantt/GanttView', () => ({
  GanttView: (props: GanttViewProps) => {
    stub.props = props;
    return <div data-testid="gantt-stub">棒 {props.items.length}</div>;
  },
  scrollToToday: vi.fn(),
}));
const poll: { opts: UseSyncPollOptions | null } = { opts: null };
vi.mock('../features/sync/useSyncPoll', () => ({
  useSyncPoll: (opts: UseSyncPollOptions) => {
    poll.opts = opts;
  },
}));

const m = messages.gantt;
const OTHER = 'b2c3d4e5-0000-4000-8000-000000000002';
const NO_PLAN = {} as SyncPlan;

const item = (id: string, over: Partial<GanttItem> = {}): GanttItem => ({
  id,
  version: 5,
  projectId: PID,
  projectName: '基幹システム更新',
  processId: null,
  name: '設計レビュー',
  plannedStartDate: '2026-12-01',
  plannedEndDate: '2026-12-05',
  status: { id: S2, name: '対応中', isDone: false },
  progress: 40,
  plannedAssignee: { id: U1, displayName: '担当者A' },
  projectIsArchived: false,
  order: 0,
  ...over,
});

function ganttBody(items: GanttItem[], over: Partial<GanttResponse> = {}): GanttResponse {
  return { cursor: 30, today: '2026-11-14', dueSoonDays: 3, processes: [], items, ...over };
}

function setup(
  role: Role,
  body: GanttResponse | ApiHandler = ganttBody([item(TID)]),
  path = '/gantt',
  extra: Record<string, ApiHandler> = {},
  archived = false,
) {
  const api = stubApi({
    ...baseRoutes(role, archived),
    'GET /views/gantt': typeof body === 'function' ? body : () => body,
    ...extra,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}
const ready = () => screen.findByTestId('gantt-stub');

beforeEach(() => {
  setPhone(false);
  stub.props = null;
  poll.opts = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-08 ガントチャート：部品へ渡す値', () => {
  it('応答の today・期限間近日数・工程・タスクを渡し、担当者は編集できる（readonly でない）', async () => {
    const { api } = setup('member', ganttBody([item(TID), item(OTHER)], { dueSoonDays: 5 }));
    await ready();
    expect(stub.props?.items).toHaveLength(2);
    expect(stub.props?.today).toBe('2026-11-14');
    expect(stub.props?.dueSoonDays).toBe(5);
    expect(stub.props?.readonly).toBe(false);
    expect(stub.props?.scale).toBe('day');
    expect(stub.props?.hideDone).toBe(false);
    expect(poll.opts?.cursor).toBe(30);
    // 担当者・期限の絞り込みは付けない（コンテキストバーの条件だけ。設計 7.8.6）
    expect([...(api.calls('GET', '/views/gantt')[0]?.query.keys() ?? [])]).toEqual([]);
  });

  it('閲覧者は閲覧のみ（readonly）', async () => {
    setup('viewer');
    await ready();
    expect(stub.props?.readonly).toBe(true);
  });

  it('スマートフォンは閲覧のみ・既定の単位は週（日程だけを出す。設計 7.8.7）', async () => {
    setPhone(true);
    setup('admin');
    await ready();
    expect(stub.props?.readonly).toBe(true);
    expect(stub.props?.phone).toBe(true);
    expect(stub.props?.scale).toBe('week');
    expect(screen.getByText(m.readOnlyPhone)).toBeInTheDocument();
  });

  it('表示単位と「完了を隠す」は URL に持つ（scale・hideDone=1）', async () => {
    const { user, router } = setup(
      'member',
      ganttBody([item(TID)]),
      '/gantt?scale=month&hideDone=1',
    );
    await ready();
    expect(stub.props?.scale).toBe('month');
    expect(stub.props?.hideDone).toBe(true);
    await user.click(screen.getByRole('radio', { name: m.scale.week }));
    await waitFor(() => expect(router.state.location.search).toContain('scale=week'));
    await user.click(screen.getByRole('checkbox', { name: m.hideDone }));
    await waitFor(() => expect(router.state.location.search).not.toContain('hideDone'));
    expect(stub.props?.hideDone).toBe(false);
  });

  it('コンテキストバーの絞り込み（プロジェクト・自分のタスク・アーカイブ）を API へ渡す', async () => {
    const { api } = setup(
      'member',
      ganttBody([item(TID)]),
      `/gantt?project=${PID}&me=1&archived=1`,
    );
    await ready();
    const req = api.calls('GET', '/views/gantt')[0];
    expect(req?.query.getAll('projectId')).toEqual([PID]);
    expect(req?.query.get('mine')).toBe('true');
    expect(req?.query.get('includeArchived')).toBe('true');
  });

  it('アーカイブ中のプロジェクトがあれば「アーカイブ中のため日程を変更できません」を常に出す', async () => {
    setup('member', ganttBody([item(TID)]), '/gantt', {}, true);
    await ready();
    expect(await screen.findByText(m.archivedBand)).toBeInTheDocument();
    expect(stub.props?.isArchived?.(PID)).toBe(true);
  });
});

describe('SCR-08 状態の表し方', () => {
  it('読み込み中はスケルトン、失敗は再読み込み、0件は「タスクがまだありません。」', async () => {
    let n = 0;
    const { user } = setup('member', () =>
      n++ < 2 ? problemResponse(500, 'INTERNAL_ERROR') : ganttBody([]),
    );
    expect(screen.getByRole('status', { name: messages.loading })).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(m.loadFailed);
    await user.click(screen.getByRole('button', { name: messages.common.reload }));
    expect(await screen.findByText(m.empty)).toBeInTheDocument();
    expect(screen.queryByTestId('gantt-stub')).not.toBeInTheDocument();
  });

  it('日付のあるタスクが0件のときの案内と、日付未設定の欄（件数・表・押すと SCR-09）', async () => {
    const un = item(OTHER, {
      plannedStartDate: null,
      plannedEndDate: null,
      name: '日付未定の作業',
    });
    const { user, router } = setup('member', ganttBody([un]));
    await ready();
    expect(screen.getByText(m.emptyDated)).toBeInTheDocument();
    const details = screen.getByText(m.undated.title(1)).closest('details');
    expect(details).toHaveAttribute('open');
    const table = within(details as HTMLElement).getByRole('table');
    expect(within(table).getByText('日付未定の作業')).toBeInTheDocument();
    expect(within(table).getByText('担当者A')).toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: m.undated.open('日付未定の作業') }));
    expect(router.state.location.pathname).toBe(`/tasks/${OTHER}`);
    expect((router.state.location.state as { background?: string }).background).toBe('gantt');
  });

  it('日付未設定の欄に、工程と予定開始日の列を出す。並びはプロジェクト → 工程 → 登録順（RV4-005・018）', async () => {
    const none = { plannedEndDate: null };
    const body = {
      ...ganttBody(
        [
          item(OTHER, { ...none, plannedStartDate: null, name: '工程なしの作業', processId: null }),
          item(TID, {
            ...none,
            plannedStartDate: '2026-12-01',
            name: '設計の作業',
            processId: 'pr1',
          }),
        ],
        { processes: [{ id: 'pr1', projectId: PID, name: '設計', sortOrder: 1 }] },
      ),
    };
    setup('member', body);
    await ready();
    const table = within(
      screen.getByText(m.undated.title(2)).closest('details') as HTMLElement,
    ).getByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual([
      m.undated.name,
      m.undated.project,
      m.undated.process,
      m.undated.start,
      m.undated.assignee,
      m.undated.status,
    ]);
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('設計の作業');
    expect(rows[1]).toHaveTextContent('設計');
    expect(rows[1]).toHaveTextContent('2026-12-01');
    expect(rows[2]).toHaveTextContent('工程なしの作業');
    expect(rows[2]).toHaveTextContent('（工程なし）');
  });

  it('日付未設定の欄の件数は「完了を隠す」に従う', async () => {
    const done = item(OTHER, {
      plannedEndDate: null,
      plannedStartDate: null,
      status: { id: S4, name: '完了', isDone: true },
    });
    setup('member', ganttBody([item(TID), done]), '/gantt?hideDone=1');
    await ready();
    expect(screen.getByText(m.undated.title(0))).toBeInTheDocument();
  });
});

describe('SCR-08 棒の操作', () => {
  it('PC：棒・Enter で SCR-09 を右側の枠で開く（背景は gantt）', async () => {
    const { router } = setup('member');
    await ready();
    act(() => stub.props?.onPick?.(TID));
    expect(router.state.location.pathname).toBe(`/tasks/${TID}`);
    expect((router.state.location.state as { background?: string }).background).toBe('gantt');
  });

  it('スマートフォン：棒をタップすると要約のシート（名前・担当者・状態・期間・期限・進捗）と［詳細を開く］', async () => {
    setPhone(true);
    const { user, router } = setup(
      'member',
      ganttBody([
        item(TID, { plannedStartDate: '2026-11-05', plannedEndDate: '2026-11-10', progress: 70 }),
      ]),
    );
    await ready();
    act(() => stub.props?.onPick?.(TID));
    const sheet = await screen.findByRole('dialog', { name: m.sheet.title });
    expect(within(sheet).getByText('設計レビュー')).toBeInTheDocument();
    expect(within(sheet).getByText('担当者A')).toBeInTheDocument();
    expect(within(sheet).getByText('対応中')).toBeInTheDocument();
    expect(within(sheet).getByText('11/05〜11/10（6日間）')).toBeInTheDocument();
    expect(within(sheet).getByText(m.due.overdue)).toBeInTheDocument();
    expect(within(sheet).getByText('70%')).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: m.sheet.open }));
    expect(router.state.location.pathname).toBe(`/tasks/${TID}`);
  });
});

describe('SCR-08 日程の保存（棒のドラッグ・キーボード編集の結果）', () => {
  const D = (s: string) => new Date(`${s}T00:00:00`);

  it('PATCH #36 に、版番号と予定開始日・予定終了日を送る。成功したら版番号を置き換える（続けて動かしても自己競合しない）', async () => {
    const { api } = setup('member', ganttBody([item(TID)]), '/gantt', {
      [`PATCH /tasks/${TID}`]: (req) => {
        const v = (req.body as { version: number }).version;
        return { version: v + 1 };
      },
    });
    await ready();
    let res = await stub.props?.save?.(TID, D('2026-12-03'), D('2026-12-07'));
    expect(res?.ok).toBe(true);
    expect(api.calls('PATCH', `/tasks/${TID}`)[0]?.body).toEqual({
      version: 5,
      plannedStartDate: '2026-12-03',
      plannedEndDate: '2026-12-07',
    });
    await waitFor(() => expect(stub.props?.items[0]?.version).toBe(6));
    res = await stub.props?.save?.(TID, D('2026-12-04'), D('2026-12-08'));
    expect(res?.ok).toBe(true);
    expect(api.calls('PATCH', `/tasks/${TID}`)[1]?.body).toMatchObject({ version: 6 });
  });

  it('開始日未設定の棒は、終了日だけを送る（開始は空のまま）', async () => {
    const { api } = setup('member', ganttBody([item(TID, { plannedStartDate: null })]), '/gantt', {
      [`PATCH /tasks/${TID}`]: () => ({ version: 6 }),
    });
    await ready();
    await stub.props?.save?.(TID, null, D('2026-12-07'));
    expect(api.calls('PATCH', `/tasks/${TID}`)[0]?.body).toEqual({
      version: 5,
      plannedEndDate: '2026-12-07',
    });
  });

  it('409：棒を戻す（ok=false・文なし）。競合ダイアログに「予定期間を 12/03〜12/07（5日間）にする操作」', async () => {
    setup('member', ganttBody([item(TID)]), '/gantt', {
      [`PATCH /tasks/${TID}`]: () => problemResponse(409, 'VERSION_CONFLICT', conflictBody(null)),
    });
    await ready();
    let res: Awaited<ReturnType<NonNullable<GanttViewProps['save']>>> | undefined;
    await act(async () => {
      res = await stub.props?.save?.(TID, D('2026-12-03'), D('2026-12-07'));
    });
    expect(res).toEqual({ ok: false, message: '' });
    expect(
      await screen.findByText(new RegExp(m.save.conflictOp('12/03〜12/07（5日間）'))),
    ).toBeInTheDocument();
    expect(screen.getByText(messages.common.conflict.notApplied)).toBeInTheDocument();
  });

  it('409 で削除済み：棒を戻して「削除されたため」と知らせる', async () => {
    setup('member', ganttBody([item(TID)]), '/gantt', {
      [`PATCH /tasks/${TID}`]: () =>
        problemResponse(409, 'VERSION_CONFLICT', conflictBody(null, true)),
    });
    await ready();
    const res = await stub.props?.save?.(TID, D('2026-12-03'), D('2026-12-07'));
    expect(res).toEqual({ ok: false, message: m.save.deleted });
  });

  it('アーカイブ（PROJECT_ARCHIVED）・権限なし（403）・その他の失敗は、棒を戻して理由を知らせる', async () => {
    let code = 'PROJECT_ARCHIVED';
    setup('member', ganttBody([item(TID)]), '/gantt', {
      [`PATCH /tasks/${TID}`]: () =>
        code === 'FORBIDDEN'
          ? problemResponse(403, 'FORBIDDEN')
          : code === 'X'
            ? problemResponse(400, 'VALIDATION_FAILED')
            : problemResponse(409, 'PROJECT_ARCHIVED'),
    });
    await ready();
    expect((await stub.props?.save?.(TID, D('2026-12-03'), D('2026-12-07')))?.message).toBe(
      m.save.archived,
    );
    code = 'FORBIDDEN';
    expect((await stub.props?.save?.(TID, D('2026-12-03'), D('2026-12-07')))?.message).toBe(
      m.save.forbidden,
    );
    code = 'X';
    const other = await stub.props?.save?.(TID, D('2026-12-03'), D('2026-12-07'));
    expect(other?.ok).toBe(false);
    expect(other?.message).toContain(m.save.failed);
  });
});

describe('SCR-08 自分の保存は他の利用者の変更として強調しない（RV4-002・003）', () => {
  it('保存の成功のあと、変更確認にその ID が来て、取り直した版が保存の応答と同じなら、強調も読み上げもしない', async () => {
    const D = (x: string) => new Date(`${x}T00:00:00`);
    let body = ganttBody([item(TID)]);
    setup('member', () => body, '/gantt', {
      [`PATCH /tasks/${TID}`]: () => ({ version: 6 }),
    });
    await ready();
    await stub.props?.save?.(TID, D('2026-12-03'), D('2026-12-07'));
    body = ganttBody([
      item(TID, { version: 6, plannedStartDate: '2026-12-03', plannedEndDate: '2026-12-07' }),
    ]);
    await act(async () => {
      await poll.opts?.reflect({ taskIds: [TID], deletedTaskIds: [], wholesale: false }, NO_PLAN);
    });
    expect(stub.props?.highlighted?.has(TID)).toBe(false);
    expect(screen.queryByText(messages.sync.reflected(1))).not.toBeInTheDocument();
  });

  it('保存のあとに他の人がさらに変えて版が進んでいれば、強調する', async () => {
    const D = (x: string) => new Date(`${x}T00:00:00`);
    let body = ganttBody([item(TID)]);
    setup('member', () => body, '/gantt', {
      [`PATCH /tasks/${TID}`]: () => ({ version: 6 }),
    });
    await ready();
    await stub.props?.save?.(TID, D('2026-12-03'), D('2026-12-07'));
    body = ganttBody([item(TID, { version: 7 })]);
    await act(async () => {
      await poll.opts?.reflect({ taskIds: [TID], deletedTaskIds: [], wholesale: false }, NO_PLAN);
    });
    await waitFor(() => expect(stub.props?.highlighted?.has(TID)).toBe(true));
  });
});

describe('SCR-08 他の利用者の変更の反映（設計 5.3）', () => {
  it('ドラッグ中は変更確認に保留を伝え、変わった棒を強調して「N 件反映しました」を読み上げる', async () => {
    let body = ganttBody([item(TID), item(OTHER)]);
    setup('member', () => body);
    await ready();
    act(() => stub.props?.onDragging?.(true));
    await waitFor(() => expect(poll.opts?.hold).toBe(true));
    act(() => stub.props?.onDragging?.(false));
    await waitFor(() => expect(poll.opts?.hold).toBe(false));

    body = ganttBody([item(TID, { name: '更新後' }), item(OTHER)], { cursor: 31 });
    await act(async () => {
      await poll.opts?.reflect({ taskIds: [TID], deletedTaskIds: [], wholesale: false }, NO_PLAN);
    });
    await waitFor(() => expect(stub.props?.highlighted?.has(TID)).toBe(true));
    expect(await screen.findByText(messages.sync.reflected(1))).toBeInTheDocument();
    expect(stub.props?.items[0]?.name).toBe('更新後');
  });
});
