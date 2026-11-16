import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { ProcessListItem, Project, ProjectMember, Role } from '../shared';
import {
  enter,
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

const m = messages.projects.detail;
const tabs = m.tabs;

/** URL の ID は UUID でなければ 404（SEC-073） */
const PID = '3f6c1e0a-5b7d-4c2e-9a41-0d8b6e2f7a10';
const NEWID = '9c2f4d6e-1a3b-4e5f-8a7b-2c4d6e8f0a12';
const NOW = '2026-11-01T10:00:00+09:00';

function proj(over: Partial<Project> = {}): Project {
  return {
    id: PID,
    name: '基幹システム更新',
    category: { id: 'c1', name: '新規開発' },
    description: '更新の説明',
    startDate: '2026-04-01',
    endDate: '2026-12-28',
    isArchived: false,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastUpdatedBy: { id: 'u2', displayName: '担当者B' },
    version: 3,
    ...over,
  };
}

const MEMBERS: ProjectMember[] = [
  { user: { id: 'u1', displayName: '山田（営業）', isActive: true }, role: 'admin', addedAt: NOW },
  { user: { id: 'u2', displayName: '担当者B', isActive: true }, role: 'member', addedAt: NOW },
];

function procs(): ProcessListItem[] {
  return [
    {
      id: 'pr1',
      projectId: PID,
      name: '要件定義',
      sortOrder: 1,
      version: 2,
      updatedAt: NOW,
      lastUpdatedBy: null,
      taskCount: 8,
    },
    {
      id: 'pr2',
      projectId: PID,
      name: '設計',
      sortOrder: 2,
      version: 1,
      updatedAt: NOW,
      lastUpdatedBy: null,
      taskCount: 3,
    },
    {
      id: 'pr3',
      projectId: PID,
      name: '製造',
      sortOrder: 3,
      version: 1,
      updatedAt: NOW,
      lastUpdatedBy: null,
      taskCount: 0,
    },
  ];
}

const SETTINGS = {
  cursor: 1,
  today: '2026-11-14',
  statuses: [],
  categories: [
    { id: 'c1', name: '新規開発', sortOrder: 1, version: 1 },
    { id: 'c2', name: '保守運用', sortOrder: 2, version: 1 },
  ],
  dueSoonDays: { value: 3, version: 1 },
};

const DIRECTORY = {
  items: [
    { id: 'u1', displayName: '山田（営業）', isActive: true },
    { id: 'u2', displayName: '担当者B', isActive: true },
    { id: 'u3', displayName: '担当者C', isActive: true },
    { id: 'u4', displayName: '退職者D', isActive: false },
  ],
};

function setup(
  role: Role = 'admin',
  routes: Record<string, ApiHandler> = {},
  path = `/projects/${PID}`,
) {
  const api = stubApi({
    'GET /auth/session': () => makeSession(role),
    [`GET /projects/${PID}`]: () => proj(),
    [`GET /projects/${PID}/members`]: () => ({ items: MEMBERS }),
    [`GET /projects/${PID}/processes`]: () => ({ items: procs() }),
    'GET /settings': () => SETTINGS,
    'GET /users/directory': () => DIRECTORY,
    'GET /projects': () => ({ items: [] }),
    ...routes,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}

// Mantine の Select は、入力欄とリストの両方にラベルが付く。入力欄だけを取る
const addInput = () =>
  screen.getAllByLabelText(m.members.addLabel).find((el) => el.tagName === 'INPUT') as HTMLElement;
const findAddInput = async () => {
  await screen.findAllByLabelText(m.members.addLabel);
  return addInput();
};

const noContent = () => new Response(null, { status: 204 });

const methodUrls = (api: ReturnType<typeof stubApi>, method: string) =>
  api.fetchMock.mock.calls
    .filter(([, init]) => (init?.method ?? 'GET').toUpperCase() === method)
    .map(([url]) => String(url));

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

async function openTab(u: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  await u.click(await screen.findByRole('tab', { name }));
}

describe('SCR-11 基本情報', () => {
  it('管理者：見出し・3つのタブ（件数つき）・基本情報の値・［アーカイブする］［変更履歴を見る］［タスクを見る］', async () => {
    setup();
    expect(
      await screen.findByRole('heading', { level: 1, name: '基幹システム更新' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: tabs.members(2) })).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: tabs.processes(3) })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: tabs.info })).toBeInTheDocument();
    expect(screen.getByLabelText('プロジェクト名（必須）')).toHaveValue('基幹システム更新');
    expect(screen.getByLabelText('区分（必須）')).toHaveValue('c1');
    expect(screen.getByLabelText(m.form.description)).toHaveValue('更新の説明');
    expect(screen.getByLabelText(m.form.startDate)).toHaveValue('2026-04-01');
    expect(screen.getByRole('button', { name: m.archive })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: m.history })).toHaveAttribute(
      'href',
      `/projects/${PID}/history`,
    );
    expect(screen.getByRole('link', { name: m.tasks })).toHaveAttribute(
      'href',
      `/tasks?project=${PID}`,
    );
  });

  it('保存：版番号つきで PATCH を送り、「保存しました。」を出す。変更がなければ送らない', async () => {
    const { api, user: u } = setup('admin', {
      [`PATCH /projects/${PID}`]: (req) =>
        proj({ ...(req.body as object), version: 4, name: '更新後' }),
    });
    const name = await screen.findByLabelText('プロジェクト名（必須）');
    await u.click(screen.getByRole('button', { name: m.form.save }));
    expect(await screen.findByText(m.form.noChange)).toBeInTheDocument();
    expect(api.calls('PATCH', `/projects/${PID}`)).toHaveLength(0);

    await u.clear(name);
    await enter(u, name, '更新後');
    await u.click(screen.getByRole('button', { name: m.form.save }));
    await waitFor(() => expect(api.calls('PATCH', `/projects/${PID}`)).toHaveLength(1));
    // 変えた項目（名前）だけを送る
    expect(api.calls('PATCH', `/projects/${PID}`)[0]?.body).toEqual({ version: 3, name: '更新後' });
    expect(await screen.findByText(m.form.saved)).toBeInTheDocument();
  });

  it('入力チェック：名前が空・100文字超・日付の前後。送信せず、まとめと項目の下に出す', async () => {
    const { api, user: u } = setup();
    const name = await screen.findByLabelText('プロジェクト名（必須）');
    await u.clear(name);
    await u.click(screen.getByRole('button', { name: m.form.save }));
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.auth.form.summary(1));
    expect(screen.getAllByText(new RegExp(m.error.nameRequired)).length).toBeGreaterThan(0);
    expect(name).toHaveAttribute('aria-invalid', 'true');

    await enter(u, name, 'あ'.repeat(101));
    await u.click(screen.getByRole('button', { name: m.form.save }));
    expect(
      await screen.findAllByText(new RegExp('100文字を超えています（現在 101 文字）')),
    ).not.toHaveLength(0);

    await u.clear(name);
    await enter(u, name, '名前');
    fireEvent.change(screen.getByLabelText(m.form.startDate), { target: { value: '2027-01-01' } });
    await u.click(screen.getByRole('button', { name: m.form.save }));
    expect((await screen.findAllByText(new RegExp(m.error.dateOrder))).length).toBeGreaterThan(0);
    expect(api.calls('PATCH', `/projects/${PID}`)).toHaveLength(0);
  });

  it('名前の重複（409 DUPLICATE_VALUE）は名前の欄の下に出す。入力は残る', async () => {
    const { user: u } = setup('admin', {
      [`PATCH /projects/${PID}`]: () =>
        problemResponse(409, 'DUPLICATE_VALUE', {
          errors: [{ field: 'name', code: 'DUPLICATE', message: 'dup' }],
        }),
    });
    const name = await screen.findByLabelText('プロジェクト名（必須）');
    await u.clear(name);
    await enter(u, name, '既存の名前');
    await u.click(screen.getByRole('button', { name: m.form.save }));
    expect((await screen.findAllByText(new RegExp(m.error.nameDuplicate))).length).toBeGreaterThan(
      0,
    );
    expect(name).toHaveValue('既存の名前');
  });

  it('競合（409）：ダイアログで最終更新者・操作を示し、［最新を読み込む］で最新の値に置き換える', async () => {
    let latest = proj();
    const { api, user: u } = setup('admin', {
      [`GET /projects/${PID}`]: () => latest,
      [`PATCH /projects/${PID}`]: () => {
        latest = proj({ name: '他の人の名前', version: 4 });
        return problemResponse(409, 'VERSION_CONFLICT', {
          conflict: {
            resource: 'project',
            id: PID,
            deleted: false,
            currentVersion: 4,
            lastUpdatedBy: { id: 'u2', displayName: '担当者B' },
            lastUpdatedAt: '2026-11-14T10:32:00+09:00',
            current: null,
          },
        });
      },
    });
    const name = await screen.findByLabelText('プロジェクト名（必須）');
    await u.clear(name);
    await enter(u, name, '自分の名前');
    await u.click(screen.getByRole('button', { name: m.form.save }));

    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    expect(dialog).toHaveTextContent(
      '担当者B さんが 2026/11/14 10:32 にこのプロジェクトを更新しました。',
    );
    expect(dialog).toHaveTextContent(messages.common.conflict.notApplied);
    expect(dialog).toHaveTextContent(messages.common.conflict.operation(m.saveOp));
    expect(
      within(dialog).getByRole('button', { name: messages.common.conflict.reload }),
    ).toHaveFocus();

    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.reload }));
    await waitFor(() =>
      expect(screen.getByLabelText('プロジェクト名（必須）')).toHaveValue('他の人の名前'),
    );
    expect(api.calls('PATCH', `/projects/${PID}`)).toHaveLength(1);
  });

  it('競合（409）で［閉じる］：他の人が変えた説明は最新に置き換わり、次の保存は名前だけを最新の版番号で送る（上書きしない。RV2-001）', async () => {
    let latest = proj();
    let first = true;
    const { api, user: u } = setup('admin', {
      [`GET /projects/${PID}`]: () => latest,
      [`PATCH /projects/${PID}`]: () => {
        if (first) {
          first = false;
          latest = proj({ version: 4, description: '他の人の説明' });
          return problemResponse(409, 'VERSION_CONFLICT', {
            conflict: {
              resource: 'project',
              id: PID,
              deleted: false,
              currentVersion: 4,
              lastUpdatedBy: null,
              lastUpdatedAt: NOW,
              current: null,
            },
          });
        }
        return proj({ version: 5, name: '自分の名前', description: '他の人の説明' });
      },
    });
    const name = await screen.findByLabelText('プロジェクト名（必須）');
    await u.clear(name);
    await enter(u, name, '自分の名前');
    await u.click(screen.getByRole('button', { name: m.form.save }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.keep }));
    expect(name).toHaveValue('自分の名前');
    // 変えていない説明は、他の人の最新の値になる
    await waitFor(() => expect(screen.getByLabelText('説明')).toHaveValue('他の人の説明'));
    await u.click(screen.getByRole('button', { name: m.form.save }));
    await waitFor(() => expect(api.calls('PATCH', `/projects/${PID}`)).toHaveLength(2));
    // 説明は送らない（古い値で他の人の変更を消さない）
    expect(api.calls('PATCH', `/projects/${PID}`)[1]?.body).toEqual({
      version: 4,
      name: '自分の名前',
    });
    expect(await screen.findByLabelText('説明')).toHaveValue('他の人の説明');
  });

  it('競合で［閉じる］：自分も他の人も変えた項目に「他の人も変更しました（最新：…）」を出す。自分だけが変えた項目には出さない', async () => {
    let latest = proj();
    let first = true;
    const { user: u } = setup('admin', {
      [`GET /projects/${PID}`]: () => latest,
      [`PATCH /projects/${PID}`]: () => {
        if (first) {
          first = false;
          latest = proj({ version: 4, name: '他の人の名前' });
          return problemResponse(409, 'VERSION_CONFLICT', {
            conflict: {
              resource: 'project',
              id: PID,
              deleted: false,
              currentVersion: 4,
              lastUpdatedBy: null,
              lastUpdatedAt: NOW,
              current: null,
            },
          });
        }
        return proj({ version: 5 });
      },
    });
    const name = await screen.findByLabelText('プロジェクト名（必須）');
    await u.clear(name);
    await enter(u, name, '自分の名前');
    const desc = screen.getByLabelText('説明');
    await u.clear(desc);
    await enter(u, desc, '自分の説明');
    await u.click(screen.getByRole('button', { name: m.form.save }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.keep }));
    const notes = await screen.findAllByText(/他の人も変更しました/);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toHaveTextContent('最新：他の人の名前');
    expect(name).toHaveValue('自分の名前');
    expect(desc).toHaveValue('自分の説明');
    // 値を最新に合わせると注意は消える
    await u.clear(name);
    await enter(u, name, '他の人の名前');
    expect(screen.queryByText(/他の人も変更しました/)).not.toBeInTheDocument();
  });
  it('アーカイブ：確認（最初の焦点は［やめる］）→ POST /archive → 「アーカイブ中のため編集できません」', async () => {
    const { api, user: u } = setup('admin', {
      [`POST /projects/${PID}/archive`]: () =>
        proj({ isArchived: true, archivedAt: NOW, version: 4 }),
    });
    await u.click(await screen.findByRole('button', { name: m.archive }));
    const dialog = await screen.findByRole('alertdialog', {
      name: m.archiveTitle('基幹システム更新'),
    });
    expect(dialog).toHaveTextContent('あとで復元できます');
    expect(within(dialog).getByRole('button', { name: messages.auth.form.cancel })).toHaveFocus();
    await u.click(within(dialog).getByRole('button', { name: m.archiveRun }));
    expect(await screen.findByText(m.archivedBanner)).toBeInTheDocument();
    expect(api.calls('POST', `/projects/${PID}/archive`)[0]?.body).toEqual({ version: 3 });
    expect(screen.queryByRole('button', { name: m.archive })).not.toBeInTheDocument();
  });

  it('アーカイブ中：バッジと帯、全入力欄が読み取り専用、保存ボタンなし。［復元］は確認なし', async () => {
    const { api, user: u } = setup('admin', {
      [`GET /projects/${PID}`]: () => proj({ isArchived: true, archivedAt: NOW }),
      [`POST /projects/${PID}/restore`]: () => proj({ version: 4 }),
    });
    expect(await screen.findByText(m.archivedBanner)).toBeInTheDocument();
    expect(screen.getByText(m.archivedBadge)).toBeInTheDocument();
    expect(screen.getByLabelText('プロジェクト名（必須）')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('区分（必須）')).toBeDisabled();
    expect(screen.queryByRole('button', { name: m.form.save })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: m.restore }));
    expect(await screen.findByText(m.restored)).toBeInTheDocument();
    expect(api.calls('POST', `/projects/${PID}/restore`)[0]?.body).toEqual({ version: 3 });
    await waitFor(() => expect(screen.queryByText(m.archivedBanner)).not.toBeInTheDocument());
  });

  it('担当者（メンバー）：読み取りだけ。編集・アーカイブ・履歴の部品を出さない', async () => {
    setup('member', {
      [`GET /projects/${PID}/members`]: () => ({
        items: MEMBERS.map((x) => ({ user: x.user, addedAt: x.addedAt })),
      }),
    });
    expect(await screen.findByLabelText('プロジェクト名（必須）')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: m.form.save })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: m.archive })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: m.history })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: m.tasks })).toBeInTheDocument();
    await openTab(userEvent.setup(), tabs.members(2));
    const table = await screen.findByRole('table', { name: m.members.tableLabel });
    expect(within(table).queryByRole('columnheader', { name: m.members.col.role })).toBeNull();
    expect(screen.queryByRole('button', { name: m.members.add })).not.toBeInTheDocument();
  });

  it('URL の ID が UUID でなければ、API を呼ばずに SCR-E「見つかりません」（SEC-073）', async () => {
    const { api } = setup('admin', {}, '/projects/..%2Fusers%3Fx');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.notFound.title }),
    ).toBeInTheDocument();
    expect(api.requests.filter((r) => r.path.startsWith('/projects'))).toHaveLength(0);
  });

  it('見出し・工程名は <bdi> で囲む（双方向の制御文字を隔離）。工程に「タスク N件」を出す', async () => {
    const { user: u } = setup();
    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(h1.querySelector('bdi')).toHaveTextContent('基幹システム更新');
    await openTab(u, tabs.processes(3));
    const list = await screen.findByRole('list', { name: m.processes.tableLabel });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]?.querySelector('bdi')).toHaveTextContent('要件定義');
    expect(rows[0]).toHaveTextContent(m.processes.taskCount(8));
    expect(rows[2]).toHaveTextContent(m.processes.taskCount(0));
  });

  it('メンバーでない・存在しない（404）は SCR-E「見つかりません」', async () => {
    setup('member', { [`GET /projects/${PID}`]: () => problemResponse(404, 'NOT_FOUND') });
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.notFound.title }),
    ).toBeInTheDocument();
  });

  it('読み込み中は骨組み。取得の失敗はエラーのカード', async () => {
    setup('admin', { [`GET /projects/${PID}`]: () => new Promise<Response>(() => undefined) });
    expect(await screen.findByRole('status', { name: m.loading })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    vi.unstubAllGlobals();
    cleanup();
    setup('admin', {
      [`GET /projects/${PID}`]: () =>
        problemResponse(500, 'INTERNAL_ERROR', { requestId: 'rq-11' }),
    });
    expect(await screen.findAllByText(m.loadFailed)).not.toHaveLength(0);
  });

  it('スマートフォン：タブをやめて縦に並べ、編集部品を出さない', async () => {
    setPhone(true);
    setup();
    expect(
      await screen.findByRole('heading', { level: 2, name: m.sections.info }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.getByLabelText('プロジェクト名（必須）')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: m.form.save })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: m.archive })).not.toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 2, name: tabs.members(2) }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: m.processes.add })).not.toBeInTheDocument();
  });
});

describe('SCR-11 メンバー', () => {
  it('管理者：権限の列・追加の候補は有効で未参加のユーザーだけ。追加は POST /members', async () => {
    const { api, user: u } = setup('admin', {
      [`POST /projects/${PID}/members`]: () => ({ user: DIRECTORY.items[2], addedAt: NOW }),
    });
    await openTab(u, tabs.members(2));
    const table = await screen.findByRole('table', { name: m.members.tableLabel });
    expect(
      within(table).getByRole('columnheader', { name: m.members.col.role }),
    ).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /担当者B/ })).toHaveTextContent('担当者');

    await u.click(addInput());
    expect(await screen.findByRole('option', { name: '担当者C' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '退職者D' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '担当者B' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('option', { name: '担当者C' }));
    await u.click(screen.getByRole('button', { name: m.members.add }));
    await waitFor(() => expect(api.calls('POST', `/projects/${PID}/members`)).toHaveLength(1));
    expect(api.calls('POST', `/projects/${PID}/members`)[0]?.body).toEqual({ userId: 'u3' });
    expect(await screen.findByText(m.members.added)).toBeInTheDocument();
  });

  it('［外す］：確認（影響の説明）→ DELETE。メンバーでなければ 404 でも成功として扱う', async () => {
    const { api, user: u } = setup('admin', {
      [`DELETE /projects/${PID}/members/u2`]: () => problemResponse(404, 'NOT_FOUND'),
    });
    await openTab(u, tabs.members(2));
    await u.click(await screen.findByRole('button', { name: m.members.removeLabel('担当者B') }));
    const dialog = await screen.findByRole('alertdialog', {
      name: m.members.confirmTitle('担当者B'),
    });
    expect(dialog).toHaveTextContent('担当者欄はそのまま残ります');
    await u.click(within(dialog).getByRole('button', { name: m.members.confirmRun }));
    expect(await screen.findByText(m.members.removed)).toBeInTheDocument();
    expect(methodUrls(api, 'DELETE')).toHaveLength(1);
  });

  it('アーカイブ中：追加・外すの部品を出さず、理由を文字で添える', async () => {
    const { user: u } = setup('admin', {
      [`GET /projects/${PID}`]: () => proj({ isArchived: true }),
    });
    await openTab(u, tabs.members(2));
    await screen.findByRole('table', { name: m.members.tableLabel });
    expect(screen.queryByRole('button', { name: m.members.add })).not.toBeInTheDocument();
    expect(screen.getAllByText(m.members.archivedReason).length).toBeGreaterThan(0);
  });

  it('メンバー追加で 400（無効なユーザー。errors に USER_INACTIVE）：追加できない旨を出す', async () => {
    const { user: u } = setup('admin', {
      [`POST /projects/${PID}/members`]: () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'userId', code: 'USER_INACTIVE', message: '無効' }],
        }),
    });
    await openTab(u, tabs.members(2));
    await u.click(await findAddInput());
    await u.click(await screen.findByRole('option', { name: '担当者C' }));
    await u.click(screen.getByRole('button', { name: m.members.add }));
    expect(await screen.findByText(m.members.inactive)).toBeInTheDocument();
  });

  it('メンバー追加で 409 PROJECT_ARCHIVED：アーカイブされた旨を出す', async () => {
    const { user: u } = setup('admin', {
      [`POST /projects/${PID}/members`]: () => problemResponse(409, 'PROJECT_ARCHIVED'),
    });
    await openTab(u, tabs.members(2));
    await u.click(await findAddInput());
    await u.click(await screen.findByRole('option', { name: '担当者C' }));
    await u.click(screen.getByRole('button', { name: m.members.add }));
    expect(await screen.findByText(messages.common.archived.body)).toBeInTheDocument();
  });
});

describe('SCR-11 工程', () => {
  it('一覧：上から順。先頭の↑と末尾の↓は無効。［↓］で PUT /order に全工程を新しい順で送る', async () => {
    const { api, user: u } = setup('admin', {
      [`PUT /projects/${PID}/processes/order`]: (req) => {
        const ids = (req.body as { items: { id: string }[] }).items.map((i) => i.id);
        return {
          items: ids.map((id, i) => ({ ...procs().find((p) => p.id === id), sortOrder: i + 1 })),
        };
      },
    });
    await openTab(u, tabs.processes(3));
    const list = await screen.findByRole('list', { name: m.processes.tableLabel });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      expect.stringContaining('要件定義'),
      expect.stringContaining('設計'),
      expect.stringContaining('製造'),
    ]);
    expect(screen.getByRole('button', { name: m.processes.upLabel('要件定義') })).toBeDisabled();
    expect(screen.getByRole('button', { name: m.processes.downLabel('製造') })).toBeDisabled();
    await u.click(screen.getByRole('button', { name: m.processes.downLabel('要件定義') }));
    await waitFor(() =>
      expect(api.calls('PUT', `/projects/${PID}/processes/order`)).toHaveLength(1),
    );
    expect(api.calls('PUT', `/projects/${PID}/processes/order`)[0]?.body).toEqual({
      items: [
        { id: 'pr2', version: 1 },
        { id: 'pr1', version: 2 },
        { id: 'pr3', version: 1 },
      ],
    });
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: m.processes.tableLabel })).getAllByRole(
          'listitem',
        )[0],
      ).toHaveTextContent('設計'),
    );
  });

  it('並べ替えは先に見た目を動かす（楽観的な更新）。409 では元の並びへ戻す', async () => {
    let release: (r: Response) => void = () => undefined;
    const { user: u } = setup('admin', {
      [`PUT /projects/${PID}/processes/order`]: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.downLabel('要件定義') }));
    const first = () =>
      within(screen.getByRole('list', { name: m.processes.tableLabel })).getAllByRole(
        'listitem',
      )[0];
    // 応答を待たずに並びが変わっている
    expect(first()).toHaveTextContent('設計');
    release(
      problemResponse(409, 'VERSION_CONFLICT', {
        conflict: {
          resource: 'process',
          id: 'pr1',
          deleted: false,
          currentVersion: 5,
          lastUpdatedBy: null,
          lastUpdatedAt: NOW,
          current: null,
        },
      }),
    );
    await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    expect(first()).toHaveTextContent('要件定義');
  });

  it('並べ替えで 400 のときも、元の並びへ戻す', async () => {
    const { user: u } = setup('admin', {
      [`PUT /projects/${PID}/processes/order`]: () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'items', code: 'ORDER_MISMATCH', message: 'x' }],
        }),
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.downLabel('要件定義') }));
    expect(await screen.findByText(m.processes.orderStale)).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: m.processes.tableLabel })).getAllByRole(
        'listitem',
      )[0],
    ).toHaveTextContent('要件定義');
  });

  it('ドラッグ：つまみを別の行へ落とすと並べ替える（↑↓の代替）', async () => {
    const { api, user: u } = setup('admin', {
      [`PUT /projects/${PID}/processes/order`]: () => ({ items: procs() }),
    });
    await openTab(u, tabs.processes(3));
    await screen.findByRole('list', { name: m.processes.tableLabel });
    const dataTransfer = { setData: () => undefined, effectAllowed: '' };
    const handle = screen.getByTestId('process-handle-0');
    fireEvent.dragStart(handle, { dataTransfer });
    const rows = screen.getAllByRole('listitem');
    const target = rows[2] as HTMLElement;
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    await waitFor(() =>
      expect(api.calls('PUT', `/projects/${PID}/processes/order`)).toHaveLength(1),
    );
    expect(
      (
        api.calls('PUT', `/projects/${PID}/processes/order`)[0]?.body as { items: { id: string }[] }
      ).items.map((i) => i.id),
    ).toEqual(['pr2', 'pr3', 'pr1']);
  });

  it('並べ替えで 400（ORDER_MISMATCH）：最新の並びを取り直して知らせる', async () => {
    const { api, user: u } = setup('admin', {
      [`PUT /projects/${PID}/processes/order`]: () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'items', code: 'ORDER_MISMATCH', message: '件数が違います' }],
        }),
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.downLabel('要件定義') }));
    expect(await screen.findByText(m.processes.orderStale)).toBeInTheDocument();
    await waitFor(() =>
      expect(api.calls('GET', `/projects/${PID}/processes`).length).toBeGreaterThanOrEqual(2),
    );
  });

  it('追加：POST。同じ名前（409 DUPLICATE_VALUE）は欄の下に出す', async () => {
    let first = true;
    const { api, user: u } = setup('admin', {
      [`POST /projects/${PID}/processes`]: () => {
        if (first) {
          first = false;
          return problemResponse(409, 'DUPLICATE_VALUE');
        }
        return { ...procs()[0], id: 'pr9', name: 'テスト' };
      },
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.add }));
    const dialog = await screen.findByRole('dialog', { name: m.processes.addTitle });
    await u.click(within(dialog).getByRole('button', { name: m.processes.submitAdd }));
    expect(
      await within(dialog).findByText(new RegExp(m.processes.nameRequired)),
    ).toBeInTheDocument();
    await enter(u, within(dialog).getByLabelText(/工程名/), '設計');
    await u.click(within(dialog).getByRole('button', { name: m.processes.submitAdd }));
    expect(
      await within(dialog).findByText(new RegExp(m.processes.nameDuplicate)),
    ).toBeInTheDocument();
    await u.clear(within(dialog).getByLabelText(/工程名/));
    await enter(u, within(dialog).getByLabelText(/工程名/), 'テスト');
    await u.click(within(dialog).getByRole('button', { name: m.processes.submitAdd }));
    expect(await screen.findByText(m.processes.added)).toBeInTheDocument();
    expect(api.calls('POST', `/projects/${PID}/processes`).map((r) => r.body)).toEqual([
      { name: '設計' },
      { name: 'テスト' },
    ]);
  });

  it('名前の変更：PATCH /processes/{id} に版番号と名前', async () => {
    const { api, user: u } = setup('admin', {
      'PATCH /processes/pr1': () => ({ ...procs()[0], name: '要求定義' }),
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.renameLabel('要件定義') }));
    const dialog = await screen.findByRole('dialog', { name: m.processes.renameTitle });
    const input = within(dialog).getByLabelText(/工程名/);
    expect(input).toHaveValue('要件定義');
    await u.clear(input);
    await enter(u, input, '要求定義');
    await u.click(within(dialog).getByRole('button', { name: m.processes.submitRename }));
    expect(await screen.findByText(m.processes.renamed)).toBeInTheDocument();
    expect(api.calls('PATCH', '/processes/pr1')[0]?.body).toEqual({ version: 2, name: '要求定義' });
  });

  it('名前の変更で 409：競合のダイアログの［閉じる］で、入力を残した名前のダイアログに戻る。次は最新の版番号で送る（RV2-007）', async () => {
    let first = true;
    let list = procs();
    const { api, user: u } = setup('admin', {
      [`GET /projects/${PID}/processes`]: () => ({ items: list }),
      'PATCH /processes/pr1': () => {
        if (first) {
          first = false;
          list = list.map((p) => (p.id === 'pr1' ? { ...p, version: 6 } : p));
          return problemResponse(409, 'VERSION_CONFLICT', {
            conflict: {
              resource: 'process',
              id: 'pr1',
              deleted: false,
              currentVersion: 6,
              lastUpdatedBy: null,
              lastUpdatedAt: NOW,
              current: null,
            },
          });
        }
        return { ...procs()[0], name: '要求定義', version: 7 };
      },
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.renameLabel('要件定義') }));
    const dialog = await screen.findByRole('dialog', { name: m.processes.renameTitle });
    const input = within(dialog).getByLabelText(/工程名/);
    await u.clear(input);
    await enter(u, input, '要求定義');
    await u.click(within(dialog).getByRole('button', { name: m.processes.submitRename }));
    const conflict = await screen.findByRole('alertdialog', {
      name: messages.common.conflict.title,
    });
    await u.click(within(conflict).getByRole('button', { name: messages.common.conflict.keep }));
    // 名前の変更のダイアログに戻り、入力は残っている
    expect(screen.getByRole('dialog', { name: m.processes.renameTitle })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/工程名/)).toHaveValue('要求定義');
    await waitFor(() =>
      expect(api.calls('GET', `/projects/${PID}/processes`).length).toBeGreaterThan(1),
    );
    await u.click(within(dialog).getByRole('button', { name: m.processes.submitRename }));
    await waitFor(() => expect(api.calls('PATCH', '/processes/pr1')).toHaveLength(2));
    expect(api.calls('PATCH', '/processes/pr1')[1]?.body).toEqual({ version: 6, name: '要求定義' });
  });

  it('名前の変更で 409［閉じる］：他の人も名前を変えていたら「他の人も変更しました（最新：…）」を出す。変えていなければ出さない（RV2-016(a)）', async () => {
    for (const othersName of ['他の人の名前', '要件定義']) {
      let first = true;
      let list = procs();
      const { user: u, unmount } = setup('admin', {
        [`GET /projects/${PID}/processes`]: () => ({ items: list }),
        'PATCH /processes/pr1': () => {
          if (first) {
            first = false;
            list = list.map((p) => (p.id === 'pr1' ? { ...p, name: othersName, version: 6 } : p));
            return problemResponse(409, 'VERSION_CONFLICT', {
              conflict: {
                resource: 'process',
                id: 'pr1',
                deleted: false,
                currentVersion: 6,
                lastUpdatedBy: null,
                lastUpdatedAt: NOW,
                current: null,
              },
            });
          }
          return { ...procs()[0], version: 7 };
        },
      });
      await openTab(u, tabs.processes(3));
      await u.click(
        await screen.findByRole('button', { name: m.processes.renameLabel('要件定義') }),
      );
      const dialog = await screen.findByRole('dialog', { name: m.processes.renameTitle });
      const input = within(dialog).getByLabelText(/工程名/);
      await u.clear(input);
      await enter(u, input, '要求定義');
      await u.click(within(dialog).getByRole('button', { name: m.processes.submitRename }));
      const conflict = await screen.findByRole('alertdialog', {
        name: messages.common.conflict.title,
      });
      await u.click(within(conflict).getByRole('button', { name: messages.common.conflict.keep }));
      const note = messages.common.othersChanged(othersName);
      if (othersName === '他の人の名前') {
        expect(await within(dialog).findByText(note)).toBeInTheDocument();
        // 入力を直すと消える
        await enter(u, within(dialog).getByLabelText(/工程名/), '！');
        expect(within(dialog).queryByText(note)).not.toBeInTheDocument();
      } else {
        await waitFor(() => expect(first).toBe(false));
        await new Promise((r) => setTimeout(r, 50));
        expect(within(dialog).queryByText(/他の人も変更しました/)).not.toBeInTheDocument();
      }
      unmount();
      cleanup();
    }
  });

  it('工程名の見えない文字（400 INVALID_FORMAT）は「表示されない文字（制御文字）が含まれています」', async () => {
    const { user: u } = setup('admin', {
      [`POST /projects/${PID}/processes`]: () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'name', code: 'INVALID_FORMAT', message: 'x' }],
        }),
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.add }));
    const dialog = await screen.findByRole('dialog', { name: m.processes.addTitle });
    await enter(u, within(dialog).getByLabelText(/工程名/), '名前');
    await u.click(within(dialog).getByRole('button', { name: m.processes.submitAdd }));
    expect(
      (await within(dialog).findAllByText(new RegExp(messages.common.invalidChars))).length,
    ).toBeGreaterThan(0);
  });

  it('削除（タスクなし）：確認だけで DELETE ?version=', async () => {
    const { api, user: u } = setup('admin', { 'DELETE /processes/pr3': noContent });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.removeLabel('製造') }));
    const dialog = await screen.findByRole('alertdialog', {
      name: m.processes.confirmTitle('製造'),
    });
    await u.click(within(dialog).getByRole('button', { name: m.processes.confirmRun }));
    expect(await screen.findByText(m.processes.removed)).toBeInTheDocument();
    const urls = methodUrls(api, 'DELETE');
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/processes/pr3?version=1');
    expect(urls[0]).not.toContain('moveTasksToNone');
  });

  it('削除（タスクあり：409 PROCESS_HAS_TASKS）：件数を示し、『工程なし』に移して削除し直す', async () => {
    let n = 0;
    const { api, user: u } = setup('admin', {
      'DELETE /processes/pr1': () =>
        ++n === 1 ? problemResponse(409, 'PROCESS_HAS_TASKS', { taskCount: 8 }) : noContent(),
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.removeLabel('要件定義') }));
    let dialog = await screen.findByRole('alertdialog');
    await u.click(within(dialog).getByRole('button', { name: m.processes.confirmRun }));
    await waitFor(() =>
      expect(screen.getByRole('alertdialog')).toHaveTextContent(
        m.processes.hasTasks('要件定義', 8),
      ),
    );
    dialog = screen.getByRole('alertdialog');
    await u.click(within(dialog).getByRole('button', { name: m.processes.moveRun }));
    expect(await screen.findByText(m.processes.removed)).toBeInTheDocument();
    const urls = methodUrls(api, 'DELETE');
    expect(urls).toHaveLength(2);
    expect(urls[0]).not.toContain('moveTasksToNone');
    expect(urls[1]).toContain('moveTasksToNone=true');
  });

  it('並べ替えの競合（409 VERSION_CONFLICT）：ダイアログ。［最新を読み込む］で取り直す', async () => {
    const { api, user: u } = setup('admin', {
      [`PUT /projects/${PID}/processes/order`]: () =>
        problemResponse(409, 'VERSION_CONFLICT', {
          conflict: {
            resource: 'process',
            id: 'pr1',
            deleted: false,
            currentVersion: 5,
            lastUpdatedBy: { id: 'u2', displayName: '担当者B' },
            lastUpdatedAt: '2026-11-14T10:32:00+09:00',
            current: null,
          },
        }),
    });
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.downLabel('要件定義') }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    expect(dialog).toHaveTextContent(messages.common.conflict.operation(m.processes.reorderOp));
    const before = api.calls('GET', `/projects/${PID}/processes`).length;
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.reload }));
    await waitFor(() =>
      expect(api.calls('GET', `/projects/${PID}/processes`).length).toBeGreaterThan(before),
    );
  });

  it('工程が0件：「工程はまだありません。」と［＋工程を追加］。アーカイブ中は部品を出さない', async () => {
    const { user: u } = setup('admin', {
      [`GET /projects/${PID}/processes`]: () => ({ items: [] }),
    });
    await openTab(u, tabs.processes(0));
    expect(await screen.findByText(m.processes.empty)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: m.processes.add })).toBeInTheDocument();
    vi.unstubAllGlobals();
    cleanup();
    const second = setup('admin', {
      [`GET /projects/${PID}`]: () => proj({ isArchived: true }),
    });
    await openTab(second.user, /工程\(3\)/);
    await screen.findAllByRole('list', { name: m.processes.tableLabel });
    expect(screen.queryByRole('button', { name: m.processes.removeLabel('製造') })).toBeNull();
  });
});

describe('SCR-11 作成（/projects/new）と入力の破棄の確認', () => {
  it('管理者以外は SCR-E「権限なし」', async () => {
    setup('member', {}, '/projects/new');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.forbidden.title }),
    ).toBeInTheDocument();
  });

  it('作成：基本情報の欄だけ（タブなし）。POST して、作成したプロジェクトの画面へ移る', async () => {
    const {
      api,
      user: u,
      router,
    } = setup(
      'admin',
      {
        'POST /projects': () => proj({ id: NEWID, name: '新規', version: 1 }),
        'GET /projects/${NEWID}': () => proj({ id: NEWID, name: '新規', version: 1 }),
        'GET /projects/${NEWID}/members': () => ({ items: [] }),
        'GET /projects/${NEWID}/processes': () => ({ items: [] }),
      },
      '/projects/new',
    );
    expect(await screen.findByRole('heading', { level: 1, name: m.newTitle })).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: m.form.saveCreate }));
    expect((await screen.findAllByText(new RegExp(m.error.nameRequired))).length).toBeGreaterThan(
      0,
    );
    expect(api.calls('POST', '/projects')).toHaveLength(0);

    await enter(u, screen.getByLabelText('プロジェクト名（必須）'), '新規');
    await u.selectOptions(screen.getByLabelText('区分（必須）'), 'c2');
    await u.click(screen.getByRole('button', { name: m.form.saveCreate }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/projects/${NEWID}`));
    expect(api.calls('POST', '/projects')[0]?.body).toEqual({
      name: '新規',
      categoryId: 'c2',
      description: null,
      startDate: null,
      endDate: null,
    });
    expect(await screen.findByRole('heading', { level: 1, name: '新規' })).toBeInTheDocument();
  });

  it('区分がないとき：システム設定へのリンクつきの案内', async () => {
    setup('admin', { 'GET /settings': () => ({ ...SETTINGS, categories: [] }) }, '/projects/new');
    expect(await screen.findByText(new RegExp(m.form.noCategories))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: m.form.toSettings })).toHaveAttribute(
      'href',
      '/admin/settings',
    );
  });

  it('入力があるとき：［キャンセル］で破棄の確認。［編集に戻る］で残り、［破棄する］で一覧へ', async () => {
    const { user: u, router } = setup('admin', {}, '/projects/new');
    await enter(u, await screen.findByLabelText('プロジェクト名（必須）'), '途中');
    await u.click(screen.getByRole('button', { name: m.form.cancel }));
    let dialog = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    expect(dialog).toHaveTextContent(messages.common.discard.body);
    expect(
      within(dialog).getByRole('button', { name: messages.common.discard.back }),
    ).toHaveFocus();
    await u.click(within(dialog).getByRole('button', { name: messages.common.discard.back }));
    expect(screen.getByLabelText('プロジェクト名（必須）')).toHaveValue('途中');
    expect(router.state.location.pathname).toBe('/projects/new');

    await u.click(screen.getByRole('button', { name: m.form.cancel }));
    dialog = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.discard.run }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
  });

  it('入力がないとき：［キャンセル］は確認なしで戻る', async () => {
    const { user: u, router } = setup('admin', {}, '/projects/new');
    await u.click(await screen.findByRole('button', { name: m.form.cancel }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
  });

  it('入力があるとき：別の画面へ移る操作（ナビゲーション）で破棄の確認', async () => {
    const { user: u, router } = setup('admin', {}, '/projects/new');
    await enter(u, await screen.findByLabelText('プロジェクト名（必須）'), '途中');
    await u.click(screen.getByRole('link', { name: messages.nav.tasks }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    expect(router.state.location.pathname).toBe('/projects/new');
    await u.click(within(dialog).getByRole('button', { name: messages.common.discard.run }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
  });

  it('編集中の［キャンセル］：確認のあと、保存済みの値に戻す', async () => {
    const { user: u } = setup();
    const name = await screen.findByLabelText('プロジェクト名（必須）');
    await enter(u, name, '追記');
    expect(name).toHaveValue('基幹システム更新追記');
    await u.click(screen.getByRole('button', { name: m.form.cancel }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.discard.run }));
    await waitFor(() =>
      expect(screen.getByLabelText('プロジェクト名（必須）')).toHaveValue('基幹システム更新'),
    );
  });

  it('工程のダイアログ：入力を変えて［キャンセル］・Esc で破棄の確認', async () => {
    const { user: u } = setup();
    await openTab(u, tabs.processes(3));
    await u.click(await screen.findByRole('button', { name: m.processes.add }));
    const dialog = await screen.findByRole('dialog', { name: m.processes.addTitle });
    await u.click(within(dialog).getByRole('button', { name: messages.common.cancel }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: m.processes.addTitle })).not.toBeInTheDocument(),
    );

    await u.click(screen.getByRole('button', { name: m.processes.add }));
    const again = await screen.findByRole('dialog', { name: m.processes.addTitle });
    await enter(u, within(again).getByLabelText(/工程名/), '途中');
    await u.keyboard('{Escape}');
    expect(
      await screen.findByRole('alertdialog', { name: messages.common.discard.title }),
    ).toBeInTheDocument();
  });
});
