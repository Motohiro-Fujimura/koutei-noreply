import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VERIFY } from '../features/csvImport/ReviewStep';
import type { CommitResult, ImportSummary } from '../features/csvImport/types';
import { messages } from '../messages';
import type { Role } from '../shared';
import { dialogZIndex, topmostDialog } from '../test/dialogStack';
import { baseRoutes, PID, U1, U2 } from '../test/taskFixtures';
import {
  enter,
  jsonResponse,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

/** SCR-13 CSV 取り込み（設計 7.13・DES-018・DES-123、API #59〜#63） */
const m = messages.csvImport;
const up = m.upload;
const rv = m.review;

const IMPORT_ID = '8d000000-0000-4000-8000-0000000000a1';
const OTHER_ID = '8d000000-0000-4000-8000-0000000000b2';
const UY = '7b000000-0000-4000-8000-0000000000c9';
const START = '/admin/csv-import';
const SIZE = '24 B';
const AT_IMPORT = `${START}/${IMPORT_ID}`;

const DIRECTORY = {
  items: [
    { id: U1, displayName: '担当者A', isActive: true },
    { id: U2, displayName: '担当者B', isActive: true },
    { id: UY, displayName: '担当者Y', isActive: true },
    { id: '7b000000-0000-4000-8000-0000000000e1', displayName: '退職者D', isActive: false },
  ],
};

function summary(over: Partial<ImportSummary> = {}): ImportSummary {
  return {
    id: IMPORT_ID,
    version: 1,
    status: 'validated',
    fileName: 'tasks.csv',
    encoding: 'UTF-8',
    totalRows: 199,
    excludedExampleRows: 1,
    unknownColumns: ['備考'],
    unknownColumnCount: 1,
    newProjects: [
      { name: '基幹システム更新', categoryName: '新規開発', taskCount: 150 },
      { name: '保守', categoryName: '改善提案', taskCount: 40 },
    ],
    newCategories: ['改善提案'],
    newProcesses: [
      { projectName: '基幹システム更新', name: '設計' },
      { projectName: '基幹システム更新', name: '開発' },
      { projectName: '保守', name: '調査' },
    ],
    existingProjects: [{ id: 'p-old', name: '旧システム保守', taskCount: 9 }],
    unmatchedAssignees: [
      { sourceName: '担当者Z', plannedRowCount: 12, actualRowCount: 12 },
      { sourceName: '担当者Y（営業）', plannedRowCount: 3, actualRowCount: 0 },
    ],
    membersToAdd: [],
    warnings: [],
    expiresAt: '2026-11-18T10:00:00+09:00',
    ...over,
  };
}

const COMMITTED: CommitResult = {
  importId: IMPORT_ID,
  status: 'committed',
  created: { categories: 1, projects: 2, processes: 3, tasks: 199 },
  addedMembers: 1,
  createdProjects: [
    { id: '3f6c1e0a-5b7d-4c2e-9a41-0d8b6e2f7a10', name: '基幹システム更新' },
    { id: 'a0000000-0000-4000-8000-0000000000aa', name: '保守' },
  ],
  excludedExampleRows: 1,
};

const csvFile = (name = 'tasks.csv', size?: number) => {
  const f = new File(['No.,案件名,タスク\n'], name, { type: 'text/csv' });
  if (size !== undefined) Object.defineProperty(f, 'size', { value: size });
  return f;
};

function setup(
  role: Role = 'admin',
  routes: Record<string, ApiHandler> = {},
  path = START,
  options: { portals?: boolean } = {},
) {
  const api = stubApi({
    ...baseRoutes(role),
    'GET /users/directory': () => DIRECTORY,
    ...routes,
  });
  const utils = renderApp(path, options);
  return { api, ...utils, user: userEvent.setup({ applyAccept: false }) };
}

type U = ReturnType<typeof userEvent.setup>;

async function chooseFile(u: U, file: File) {
  await u.upload(await screen.findByTestId('csv-file-input'), file);
}

/** Mantine の Select は、入力欄とリストの両方にラベルが付く。入力欄だけを取る */
const selectOf = (source: string) =>
  screen
    .getAllByLabelText(rv.selectLabel(source))
    .find((el) => el.tagName === 'INPUT') as HTMLElement;

async function pick(u: U, source: string, optionName: string) {
  await u.click(selectOf(source));
  await u.click(await screen.findByRole('option', { name: optionName }));
}

const uploadFailure = (errors: Record<string, unknown>[]) =>
  problemResponse(400, 'CSV_VALIDATION_FAILED', { errors });

const rowError = (over: Record<string, unknown> = {}) => ({
  row: 3,
  no: '1',
  field: '予定納期',
  value: '2026/13/40',
  code: 'DATE_INVALID',
  message: '3行目（No.1）：予定納期の形式が不正です',
  hint: '『2026/9/30』の形式（年を含む）にしてください。',
  ...over,
});

beforeEach(() => setPhone(false));
afterEach(() => {
  Object.assign(VERIFY, { intervalMs: 5000, giveUpMs: 120_000 });
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-13 入口の制御', () => {
  it('管理者以外は「権限なし」（担当者・閲覧者。SCR-E）', async () => {
    for (const role of ['member', 'viewer'] as const) {
      setup(role);
      expect(
        await screen.findByRole('heading', { level: 1, name: messages.error.forbidden.title }),
      ).toBeInTheDocument();
      cleanup();
    }
  });

  it('スマートフォンでは「PC で操作してください」（管理者でも）', async () => {
    setPhone(true);
    setup('admin');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.pcOnly.title }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('csv-file-input')).not.toBeInTheDocument();
  });

  it('管理者の PC：管理メニューに［CSV 取り込み］の入口がある', async () => {
    const { user: u } = setup('admin');
    await screen.findByRole('heading', { level: 1, name: m.title });
    await u.click(screen.getByRole('button', { name: new RegExp(messages.nav.admin) }));
    expect(await screen.findByRole('menuitem', { name: messages.nav.csvImport })).toHaveAttribute(
      'href',
      START,
    );
  });

  it('段階の表示：現在の段階を文字「現在」と aria-current で示す', async () => {
    setup();
    const steps = await screen.findByRole('navigation', { name: m.stepsLabel });
    const current = within(steps).getByRole('listitem', { current: 'step' });
    expect(current).toHaveTextContent(`${m.steps[0]}（${m.current}）`);
    expect(within(steps).getAllByRole('listitem')).toHaveLength(4);
  });
});

describe('① ファイルを選ぶ', () => {
  it('説明（形式・サイズ・新規登録のみ・年を含む日付・説明書）を出す。未選択で［検査する］は画面で止める', async () => {
    const { api, user: u } = setup();
    for (const note of up.notes) expect(await screen.findByText(note)).toBeInTheDocument();
    expect(screen.getByText(up.guide)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: up.inspect }));
    expect(await screen.findByRole('alert')).toHaveTextContent(up.noFile);
    expect(api.calls('POST', '/csv-imports')).toHaveLength(0);
  });

  it('拡張子が .csv でない・5MB を超える：送らずに文言を出す。選んだファイル名と大きさを示す', async () => {
    const { api, user: u } = setup();
    await chooseFile(u, csvFile('tasks.xlsx'));
    expect(screen.getByText(up.selected('tasks.xlsx', SIZE))).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: up.inspect }));
    expect(await screen.findByRole('alert')).toHaveTextContent(up.notCsv('tasks.xlsx'));

    await chooseFile(u, csvFile('big.csv', Math.round(7.2 * 1024 * 1024)));
    await u.click(screen.getByRole('button', { name: up.inspect }));
    expect(await screen.findByRole('alert')).toHaveTextContent(up.tooLarge('7.2 MB'));
    expect(api.calls('POST', '/csv-imports')).toHaveLength(0);
  });

  it('ドロップでもファイルを選べる（ボタンでもキーボードで選べる）', async () => {
    setup();
    const zone = (await screen.findByText(up.dropZone)).parentElement as HTMLElement;
    fireEvent.drop(zone, { dataTransfer: { files: [csvFile('dropped.csv')] } });
    expect(await screen.findByText(up.selected('dropped.csv', SIZE))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: up.pick })).toBeEnabled();
  });

  it('検査：POST /csv-imports に multipart の file を送り、検査済みの URL（:importId）へ移って③を出す', async () => {
    const {
      api,
      router,
      user: u,
    } = setup('admin', {
      'POST /csv-imports': () => jsonResponse(summary(), { status: 201 }),
      [`GET /csv-imports/${IMPORT_ID}`]: () => summary(),
    });
    await chooseFile(u, csvFile());
    await u.click(screen.getByRole('button', { name: up.inspect }));
    expect(await screen.findByRole('heading', { name: rv.heading })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(AT_IMPORT);
    const init = api.fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[1] as RequestInit;
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('file')).toBeInstanceOf(File);
    expect(new Headers(init.headers).get('X-CSRF-Token')).toBe('csrf-token-1');
    // 作ったばかりの取り込みは取り直さない（キャッシュに入れてある）
    expect(api.calls('GET', `/csv-imports/${IMPORT_ID}`)).toHaveLength(0);
  });

  it('検査中：進行の表示と［やめる］。やめると待ち受けをやめ、取り込まれていない旨を出す', async () => {
    const { api, user: u } = setup();
    const original = api.fetchMock.getMockImplementation();
    api.fetchMock.mockImplementation((input, init) => {
      if (String(input).endsWith('/csv-imports') && init?.method === 'POST') {
        return new Promise<Response>((_, reject) =>
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          ),
        );
      }
      return original?.(input, init) as Promise<Response>;
    });
    await chooseFile(u, csvFile());
    await u.click(screen.getByRole('button', { name: up.inspect }));
    expect(await screen.findByText(up.inspecting)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: up.cancelInspect }));
    expect(await screen.findByText(up.inspectCancelled)).toBeInTheDocument();
    expect(screen.queryByText(up.inspecting)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: up.inspect })).toBeEnabled();
  });

  it('通信の失敗：設計の文言。ファイル全体の誤り（行なし）は上部の警告に理由と直し方を出し、①のまま', async () => {
    let n = 0;
    const { user: u } = setup('admin', {
      'POST /csv-imports': () => {
        if (n++ === 0) throw new TypeError('network');
        return uploadFailure([
          {
            row: null,
            no: null,
            field: null,
            value: null,
            code: 'CSV_HEADER_NOT_FOUND',
            message: '見出し行（「案件名」と「タスク」を含む行）が見つかりません。',
            hint: 'Excel のタスク一覧を、見出し行を書き換えずに保存し直してください。',
          },
        ]);
      },
    });
    await chooseFile(u, csvFile());
    await u.click(screen.getByRole('button', { name: up.inspect }));
    expect(await screen.findByRole('alert')).toHaveTextContent(up.failed);
    await u.click(screen.getByRole('button', { name: up.inspect }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        '見出し行（「案件名」と「タスク」を含む行）が見つかりません。',
      ),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('保存し直してください');
    expect(screen.getByRole('heading', { name: up.heading })).toBeInTheDocument();
  });

  it('413（5MB 超）・5xx は共通の文言で、ファイルの選択は残る', async () => {
    const { user: u } = setup('admin', {
      'POST /csv-imports': () =>
        problemResponse(413, 'FILE_TOO_LARGE', { detail: 'ファイルが5MBを超えています。' }),
    });
    await chooseFile(u, csvFile());
    await u.click(screen.getByRole('button', { name: up.inspect }));
    expect(await screen.findByRole('alert')).toHaveTextContent('ファイルが5MBを超えています。');
    expect(screen.getByText(up.selected('tasks.csv', SIZE))).toBeInTheDocument();
  });
});

describe('② 検査結果（エラー一覧。DES-123）', () => {
  const ERRORS = [
    rowError({
      row: 6,
      no: '4',
      field: '予定工数(h)',
      value: '1.333',
      code: 'HOURS_SCALE',
      message: '6行目（No.4）：予定工数(h)は小数第2位までです',
      hint: '例：1.25',
    }),
    rowError(),
    rowError({
      row: 5,
      no: null,
      field: '進捗ステータス',
      value: 'あ'.repeat(60),
      code: 'STATUS_UNKNOWN',
      message: '5行目：進捗ステータスが設定にない値です',
      hint: '設定の状態名のいずれかにしてください。',
    }),
  ];

  async function toErrors(u: U) {
    await chooseFile(u, csvFile());
    await u.click(screen.getByRole('button', { name: up.inspect }));
    return screen.findByRole('table', { name: m.errors.tableLabel });
  }

  it('全件を行・No.・項目・値・理由と直し方で出し、見出しは role=alert。行番号の昇順', async () => {
    const { router, user: u } = setup('admin', {
      'POST /csv-imports': () => uploadFailure(ERRORS),
    });
    const table = await toErrors(u);
    expect(screen.getByRole('alert')).toHaveTextContent(m.errors.summary(3));
    expect(router.state.location.pathname).toBe(START);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => within(r).getAllByRole('cell')[0]?.textContent)).toEqual([
      '3',
      '5',
      '6',
    ]);
    const first = within(rows[0] as HTMLElement).getAllByRole('cell');
    expect(first.map((c) => c.textContent)).toEqual([
      '3',
      '1',
      '予定納期',
      '2026/13/40',
      '予定納期の形式が不正です 『2026/9/30』の形式（年を含む）にしてください。',
    ]);
    // No. がないときは「―」。長い値は40文字で省略し、全文は名札（title）
    const second = within(rows[1] as HTMLElement).getAllByRole('cell');
    expect(second[1]).toHaveTextContent(m.errors.noValue);
    expect(second[3]).toHaveTextContent(`${'あ'.repeat(40)}…`);
    expect(within(second[3] as HTMLElement).getByTitle('あ'.repeat(60))).toBeInTheDocument();
    // 段階の表示は②
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent(m.steps[1]);
  });

  it('項目で絞り込み・項目順に並べ替え・件数の表示（「3件中 1件を表示」）', async () => {
    const { user: u } = setup('admin', { 'POST /csv-imports': () => uploadFailure(ERRORS) });
    const table = await toErrors(u);
    expect(screen.getByText(m.errors.count(3, 3))).toBeInTheDocument();
    await u.selectOptions(screen.getByLabelText(m.errors.filterLabel), '予定納期');
    expect(await screen.findByText(m.errors.count(1, 3))).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    await u.selectOptions(screen.getByLabelText(m.errors.filterLabel), '');
    await u.selectOptions(screen.getByLabelText(m.errors.sortLabel), 'field');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
  });

  it('件数が多くても全件を数え、描く行は一部だけ（仮想スクロール）', async () => {
    const many = Array.from({ length: 5000 }, (_, i) =>
      rowError({ row: i + 2, no: String(i + 1) }),
    );
    const { user: u } = setup('admin', { 'POST /csv-imports': () => uploadFailure(many) });
    const table = await toErrors(u);
    expect(screen.getByRole('alert')).toHaveTextContent(m.errors.summary(5000));
    expect(screen.getByText(m.errors.count(5000, 5000))).toBeInTheDocument();
    expect(table).toHaveAttribute('aria-rowcount', '5001');
    expect(within(table).getAllByRole('row').length).toBeLessThan(200);
  });

  it('サーバーが一部だけを返した（errorsTruncated）：総数と「先頭 N 件を表示」の注記を出す（RV5-001）', async () => {
    const part = Array.from({ length: 5000 }, (_, i) =>
      rowError({ row: i + 2, no: String(i + 1) }),
    );
    const { user: u } = setup('admin', {
      'POST /csv-imports': () =>
        problemResponse(400, 'CSV_VALIDATION_FAILED', {
          errors: part,
          errorCount: 12000,
          errorsTruncated: true,
        }),
    });
    await toErrors(u);
    expect(screen.getByRole('alert')).toHaveTextContent(m.errors.summary(12000, 5000));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'エラーが 12,000 件あります（先頭 5,000 件を表示）',
    );
    expect(screen.getByRole('alert')).toHaveTextContent(m.errors.truncatedHint);
    expect(screen.getByText(/5000件中 5000件を表示/)).toHaveTextContent('（全体で 12,000 件）');
  });

  it('切り詰めがない（errorsTruncated: false）：件数だけで、注記は出さない', async () => {
    const { user: u } = setup('admin', {
      'POST /csv-imports': () =>
        problemResponse(400, 'CSV_VALIDATION_FAILED', {
          errors: ERRORS,
          errorCount: 3,
          errorsTruncated: false,
        }),
    });
    await toErrors(u);
    expect(screen.getByRole('alert')).toHaveTextContent(m.errors.summary(3));
    expect(screen.getByRole('alert')).not.toHaveTextContent('先頭');
    expect(screen.queryByText(m.errors.truncatedHint)).not.toBeInTheDocument();
  });

  it('［ファイルを選び直す］で①へ戻る（選択は空）。行なしの誤りが混じるときは一覧の上に出す', async () => {
    const { user: u } = setup('admin', {
      'POST /csv-imports': () =>
        uploadFailure([
          ...ERRORS,
          {
            row: null,
            no: null,
            field: null,
            value: null,
            code: 'CSV_MALFORMED',
            message: '形式が不正です',
          },
        ]),
    });
    await toErrors(u);
    expect(screen.getByRole('alert')).toHaveTextContent('形式が不正です');
    expect(screen.getByRole('alert')).toHaveTextContent(m.errors.summary(3));
    await u.click(screen.getByRole('button', { name: m.errors.reselect }));
    expect(await screen.findByRole('heading', { name: up.heading })).toBeInTheDocument();
    expect(screen.getByText(up.none)).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent(m.steps[0]);
  });
});

describe('③ 確認と担当者の対応付け', () => {
  let current: ImportSummary;
  beforeEach(() => {
    current = summary();
  });

  function setupReview(extra: Record<string, ApiHandler> = {}) {
    return setup(
      'admin',
      { [`GET /csv-imports/${IMPORT_ID}`]: () => current, ...extra },
      AT_IMPORT,
    );
  }

  /** PUT の保存を再現する（対応付けと版を更新し、メンバーに追加される人を返す） */
  const putMapping: ApiHandler = (req) => {
    const body = req.body as {
      version: number;
      mappings: { sourceName: string; userId: string | null }[];
    };
    current = summary({
      version: body.version + 1,
      unmatchedAssignees: current.unmatchedAssignees.map((a) => ({
        ...a,
        mapping: {
          userId: body.mappings.find((x) => x.sourceName === a.sourceName)?.userId ?? null,
        },
      })),
      membersToAdd: body.mappings
        .filter((x) => x.userId !== null)
        .map((x) => ({
          userId: x.userId as string,
          displayName: x.userId === UY ? '担当者Y' : '担当者A',
          projectName: '基幹システム更新',
        })),
    });
    return current;
  };

  it('知らない見出しは1件ずつ <bdi> で囲み、多いときは「ほか N 件」にする（SEC-100）', async () => {
    current = summary({
      unknownColumns: Array.from({ length: 25 }, (_, i) => (i === 0 ? '‮evil' : `列${i}`)),
      unknownColumnCount: 80,
    });
    setupReview();
    expect(await screen.findByRole('heading', { name: rv.heading })).toBeInTheDocument();
    const li = screen.getByText(/読み飛ばす列：/);
    expect(li.querySelectorAll('bdi')).toHaveLength(20);
    expect(li).toHaveTextContent('、ほか 60 件（知らない見出しの列は取り込みません）');
    expect(li.querySelector('bdi')?.textContent).toBe('‮evil');
  });

  it('取り込む内容の要約（件数・除外・読み飛ばす列・作る／追加先・名前の折りたたみ）と、段階③', async () => {
    current = summary({
      newProjects: Array.from({ length: 7 }, (_, i) => ({
        name: `新プロジェクト${i + 1}`,
        categoryName: '新規開発',
        taskCount: 1,
      })),
    });
    const { user: u } = setupReview();
    expect(await screen.findByRole('heading', { name: rv.heading })).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`^${rv.tasks(199)}`))).toHaveTextContent(rv.excluded(1));
    expect(screen.getByText(/読み飛ばす列：/)).toHaveTextContent('読み飛ばす列：備考（知らない');
    expect(screen.getByText(new RegExp(rv.newProjects(7)))).toHaveTextContent(rv.newCategories(1));
    expect(screen.getByText(new RegExp(rv.newProjects(7)))).toHaveTextContent(rv.newProcesses(3));
    expect(screen.getByText(new RegExp(rv.existingProjects(1)))).toHaveTextContent(
      '旧システム保守（9 件）',
    );
    // 多いときは折りたたみ
    expect(screen.queryByText('新プロジェクト7')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: rv.showAll }));
    expect(screen.getByText('新プロジェクト7')).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent(m.steps[2]);
  });

  it("警告（DUPLICATE_FILE・先頭の「'」・式のような値）を出す", async () => {
    current = summary({
      warnings: [
        { code: 'DUPLICATE_FILE', message: 'x' },
        { code: 'LEADING_APOSTROPHE_REMOVED', message: 'x', count: 2 },
        { code: 'FORMULA_LIKE_VALUES', message: 'x', count: 5 },
        { code: 'OTHER', message: 'サーバーの文言' },
      ],
    });
    setupReview();
    expect(await screen.findByText(rv.warnings.DUPLICATE_FILE)).toBeInTheDocument();
    expect(screen.getByText(rv.warnings.LEADING_APOSTROPHE_REMOVED(2))).toBeInTheDocument();
    expect(screen.getByText(rv.warnings.FORMULA_LIKE_VALUES(5))).toBeInTheDocument();
    expect(screen.getByText('サーバーの文言')).toBeInTheDocument();
  });

  it('対応付けの表：使われている欄・行数。初期値は「選択してください」。候補を先頭に、有効なユーザーだけ', async () => {
    const { user: u } = setupReview();
    const table = await screen.findByRole('table', { name: rv.mappingTable });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('担当者Z');
    expect(rows[0]).toHaveTextContent('予定・実');
    expect(rows[0]).toHaveTextContent('12');
    expect(rows[1]).toHaveTextContent('担当者Y（営業）');
    expect(rows[1]).toHaveTextContent('予定');
    expect(selectOf('担当者Z')).toHaveAttribute('placeholder', rv.selectPlaceholder);
    expect(screen.getByText(rv.unselected(2))).toBeInTheDocument();

    await u.click(selectOf('担当者Y（営業）'));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual([
      rv.noneOption,
      '担当者Y', // 候補（名前が近い）
      '担当者A',
      '担当者B',
    ]);
    expect(screen.getByText(rv.groupCandidates)).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '退職者D' })).not.toBeInTheDocument();
  });

  it('すべて選ぶと PUT で保存し（版・全員分）、メンバーに追加される人を確定の前に出す', async () => {
    const { api, user: u } = setupReview({
      [`PUT /csv-imports/${IMPORT_ID}/assignee-mapping`]: putMapping,
    });
    await screen.findByRole('table', { name: rv.mappingTable });
    await pick(u, '担当者Z', '担当者A');
    // まだ1つ未選択：保存しない
    expect(api.calls('PUT', `/csv-imports/${IMPORT_ID}/assignee-mapping`)).toHaveLength(0);
    await pick(u, '担当者Y（営業）', rv.noneOption);
    await waitFor(() =>
      expect(api.calls('PUT', `/csv-imports/${IMPORT_ID}/assignee-mapping`)).toHaveLength(1),
    );
    expect(api.calls('PUT', `/csv-imports/${IMPORT_ID}/assignee-mapping`)[0]?.body).toEqual({
      version: 1,
      mappings: [
        { sourceName: '担当者Z', userId: U1 },
        { sourceName: '担当者Y（営業）', userId: null },
      ],
    });
    expect(await screen.findByRole('heading', { name: rv.membersHeading })).toBeInTheDocument();
    expect(screen.getByText(rv.member('担当者A', '基幹システム更新'))).toBeInTheDocument();
    expect(screen.getByText(rv.noneNote)).toBeInTheDocument();
  });

  it('［すべて「未設定」にする］：全員を未設定にして保存する', async () => {
    const { api, user: u } = setupReview({
      [`PUT /csv-imports/${IMPORT_ID}/assignee-mapping`]: putMapping,
    });
    await u.click(await screen.findByRole('button', { name: rv.allNone }));
    await waitFor(() =>
      expect(api.calls('PUT', `/csv-imports/${IMPORT_ID}/assignee-mapping`)).toHaveLength(1),
    );
    expect(
      (
        api.calls('PUT', `/csv-imports/${IMPORT_ID}/assignee-mapping`)[0]?.body as {
          mappings: { userId: null }[];
        }
      ).mappings.map((x) => x.userId),
    ).toEqual([null, null]);
    expect(selectOf('担当者Z')).toHaveValue(rv.noneOption);
  });

  it('未選択のまま［取り込みを確定］：確定せず、上部に文言を出して最初の未選択に焦点を移す', async () => {
    const { api, user: u } = setupReview();
    await screen.findByRole('table', { name: rv.mappingTable });
    await pick(u, '担当者Y（営業）', '担当者Y');
    await u.click(screen.getByRole('button', { name: rv.commit }));
    expect(await screen.findByRole('alert')).toHaveTextContent(rv.unselectedAlert(1));
    await waitFor(() => expect(selectOf('担当者Z')).toHaveFocus());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.calls('POST', `/csv-imports/${IMPORT_ID}/commit`)).toHaveLength(0);
  });

  it('メモが2,000文字を超える（400 IMPORT_MEMO_OVERFLOW）：該当行を示し、②へは戻らない。確定は押せない', async () => {
    const { user: u } = setupReview({
      [`PUT /csv-imports/${IMPORT_ID}/assignee-mapping`]: () =>
        problemResponse(400, 'IMPORT_MEMO_OVERFLOW', {
          errors: [
            {
              row: 12,
              no: '9',
              field: 'メモ',
              value: null,
              code: 'IMPORT_MEMO_OVERFLOW',
              message: 'x',
            },
          ],
        }),
    });
    await u.click(await screen.findByRole('button', { name: rv.allNone }));
    const alert = await screen.findByText(rv.memoOverflow);
    expect(alert.closest('[role="alert"]')).toHaveTextContent(rv.memoOverflowRow(12, '9'));
    expect(screen.getByRole('button', { name: rv.commit })).toBeDisabled();
    expect(screen.getByRole('heading', { name: rv.heading })).toBeInTheDocument();
    // 選び直すと、また保存を試みる
    await pick(u, '担当者Z', '担当者A');
  });

  it('取り込むタスクが0件：説明を出し、確定の部品は出さない', async () => {
    current = summary({ totalRows: 0, unmatchedAssignees: [], newProjects: [] });
    const { api, user: u } = setupReview({
      [`DELETE /csv-imports/${IMPORT_ID}`]: () => new Response(null, { status: 204 }),
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(rv.empty);
    expect(screen.queryByRole('button', { name: rv.commit })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: m.errors.reselect }));
    await waitFor(() => expect(api.calls('DELETE', `/csv-imports/${IMPORT_ID}`)).toHaveLength(1));
    expect(await screen.findByRole('heading', { name: up.heading })).toBeInTheDocument();
  });

  it('［中止］：確認ののち DELETE して①へ戻る。［戻る］なら何もしない', async () => {
    const {
      api,
      router,
      user: u,
    } = setupReview({
      [`DELETE /csv-imports/${IMPORT_ID}`]: () => new Response(null, { status: 204 }),
    });
    await u.click(await screen.findByRole('button', { name: rv.cancel }));
    const dialog = await screen.findByRole('alertdialog', { name: rv.cancelTitle });
    await u.click(within(dialog).getByRole('button', { name: rv.cancelBack }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.calls('DELETE', `/csv-imports/${IMPORT_ID}`)).toHaveLength(0);

    await u.click(screen.getByRole('button', { name: rv.cancel }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: rv.cancelTitle })).getByRole('button', {
        name: rv.cancelRun,
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(START));
    expect(await screen.findByRole('heading', { name: up.heading })).toBeInTheDocument();
  });

  it('入力破棄の確認：保存していない選択があるまま画面を離れるとき（［編集に戻る］で残る・［破棄する］で離れる）', async () => {
    const { router, user: u } = setupReview();
    await screen.findByRole('table', { name: rv.mappingTable });
    await pick(u, '担当者Z', '担当者A'); // 1つだけ選んだ（まだ保存されない）
    await u.click(screen.getByRole('link', { name: messages.nav.tasks }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.discard.back }));
    expect(router.state.location.pathname).toBe(AT_IMPORT);
    await u.click(screen.getByRole('link', { name: messages.nav.tasks }));
    await u.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: messages.common.discard.run,
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
  });

  it('選択がなければ、確認なしで離れられる', async () => {
    const { router, user: u } = setupReview();
    await screen.findByRole('table', { name: rv.mappingTable });
    await u.click(screen.getByRole('link', { name: messages.nav.tasks }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
  });
});

describe('確定（再認証・完了・失敗）', () => {
  const COMMIT_PATH = `/csv-imports/${IMPORT_ID}/commit`;
  let current: ImportSummary;

  /** すべて対応付け済み（保存済み）の取り込み */
  const mapped = (over: Partial<ImportSummary> = {}) =>
    summary({
      version: 2,
      unmatchedAssignees: [
        { sourceName: '担当者Z', plannedRowCount: 12, actualRowCount: 12, mapping: { userId: U1 } },
        {
          sourceName: '担当者Y（営業）',
          plannedRowCount: 3,
          actualRowCount: 0,
          mapping: { userId: null },
        },
      ],
      membersToAdd: [{ userId: U1, displayName: '担当者A', projectName: '基幹システム更新' }],
      ...over,
    });

  beforeEach(() => {
    current = mapped();
  });

  function setupCommit(
    extra: Record<string, ApiHandler> = {},
    options: { portals?: boolean } = {},
  ) {
    return setup(
      'admin',
      {
        [`GET /csv-imports/${IMPORT_ID}`]: () => current,
        'POST /auth/reauth': () => ({ reauthExpiresAt: '2026-11-17T10:05:00+09:00' }),
        ...extra,
      },
      AT_IMPORT,
      options,
    );
  }

  async function clickCommit(u: U) {
    await u.click(await screen.findByRole('button', { name: rv.commit }));
  }

  async function runDialog(u: U) {
    const dialog = await screen.findByRole('alertdialog', { name: rv.confirmTitle });
    await u.click(within(dialog).getByRole('button', { name: rv.confirmRun }));
    return dialog;
  }

  it('保存済みの対応付けが初期値になる（確認なしに確定でき、保存は繰り返さない）', async () => {
    const { api } = setupCommit();
    await screen.findByRole('table', { name: rv.mappingTable });
    await waitFor(() => expect(selectOf('担当者Z')).toHaveValue('担当者A'));
    expect(selectOf('担当者Y（営業）')).toHaveValue(rv.noneOption);
    expect(screen.queryByText(rv.unselected(1))).not.toBeInTheDocument();
    expect(api.calls('PUT', `/csv-imports/${IMPORT_ID}/assignee-mapping`)).toHaveLength(0);
  });

  it('確認ダイアログ（件数・取り消せない旨・メンバー追加の人数）→ 登録する → 完了（見出しに焦点・role=status）', async () => {
    const { api, user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => COMMITTED,
    });
    await clickCommit(u);
    const dialog = await screen.findByRole('alertdialog', { name: rv.confirmTitle });
    expect(dialog).toHaveTextContent(rv.confirmBody(199));
    expect(dialog).toHaveTextContent(rv.confirmMembers(1));
    // 最初の焦点は［やめる］
    expect(within(dialog).getByRole('button', { name: rv.confirmBack })).toHaveFocus();
    await u.click(within(dialog).getByRole('button', { name: rv.confirmRun }));

    const heading = await screen.findByRole('heading', { name: m.done.heading(199) });
    expect(heading).toHaveTextContent(m.done.heading(199));
    await waitFor(() => expect(heading).toHaveFocus());
    expect(api.calls('POST', COMMIT_PATH)[0]?.body).toEqual({ version: 2 });
    expect(screen.getByText(m.done.newProjects('基幹システム更新、保守'))).toBeInTheDocument();
    expect(screen.getByText(m.done.addedMembers(1))).toBeInTheDocument();
    expect(screen.getByText(m.done.verify)).toBeInTheDocument();
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent(m.steps[3]);
    // 新しく作ったプロジェクトを選択した状態の SCR-06 へ
    await waitFor(() =>
      expect(screen.getByRole('link', { name: m.done.viewTasks })).toHaveAttribute(
        'href',
        `/tasks?project=${PID},a0000000-0000-4000-8000-0000000000aa`,
      ),
    );
  });

  it('再認証：403 REAUTH_REQUIRED → 確認コード → 同じ内容で1回だけ送り直す（版は同じ）', async () => {
    let first = true;
    const { api, user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => {
        if (first) {
          first = false;
          return problemResponse(403, 'REAUTH_REQUIRED');
        }
        return COMMITTED;
      },
    });
    await clickCommit(u);
    await runDialog(u);
    const reauth = await screen.findByRole('alertdialog', { name: messages.auth.reauth.title });
    await enter(u, within(reauth).getByLabelText('確認コード（必須）'), '123456');
    await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.submit }));
    expect(await screen.findByRole('heading', { name: m.done.heading(199) })).toBeInTheDocument();
    expect(api.calls('POST', COMMIT_PATH)).toHaveLength(2);
    expect(api.calls('POST', COMMIT_PATH).map((c) => c.body)).toEqual([
      { version: 2 },
      { version: 2 },
    ]);
    expect(api.calls('POST', '/auth/reauth')).toHaveLength(1);
  });

  it('再認証のダイアログは、開いたままの確認ダイアログより前面に出る（本番と同じポータル。BUG-009）', async () => {
    const { user: u } = setupCommit(
      { [`POST ${COMMIT_PATH}`]: () => problemResponse(403, 'REAUTH_REQUIRED') },
      { portals: true },
    );
    await clickCommit(u);
    const confirm = await runDialog(u);
    const reauth = await screen.findByRole('alertdialog', { name: messages.auth.reauth.title });
    expect(confirm).toBeInTheDocument();
    await waitFor(() => expect(topmostDialog()).toBe(reauth));
    expect(dialogZIndex(reauth)).toBeGreaterThan(dialogZIndex(confirm) ?? Infinity);
    await waitFor(() => expect(within(reauth).getByLabelText('確認コード（必須）')).toHaveFocus());
  });

  it('再認証をやめる：確定は実行されず、確認ダイアログに戻る', async () => {
    const { api, user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => problemResponse(403, 'REAUTH_REQUIRED'),
    });
    await clickCommit(u);
    await runDialog(u);
    const reauth = await screen.findByRole('alertdialog', { name: messages.auth.reauth.title });
    await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.cancel }));
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: messages.auth.reauth.title }),
      ).not.toBeInTheDocument(),
    );
    expect(api.calls('POST', COMMIT_PATH)).toHaveLength(1);
    expect(screen.getByRole('alertdialog', { name: rv.confirmTitle })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: m.done.heading(199) })).not.toBeInTheDocument();
  });

  it('確定中は進行の表示で二重の送信を防ぐ（ボタンを無効にする）', async () => {
    let finish: (r: Response) => void = () => undefined;
    const { api, user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => new Promise<Response>((resolve) => (finish = resolve)),
    });
    await clickCommit(u);
    const dialog = await runDialog(u);
    expect(await within(dialog).findByRole('button', { name: rv.confirmBusy })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: rv.confirmBack })).toBeDisabled();
    expect(api.calls('POST', COMMIT_PATH)).toHaveLength(1);
    finish(jsonResponse(COMMITTED));
    expect(await screen.findByRole('heading', { name: m.done.heading(199) })).toBeInTheDocument();
  });

  it('DUPLICATE_FILE：確定の前に確認を1つ挟む（［やめる］なら先へ進まない）', async () => {
    current = mapped({ warnings: [{ code: 'DUPLICATE_FILE', message: 'x' }] });
    const { api, user: u } = setupCommit({ [`POST ${COMMIT_PATH}`]: () => COMMITTED });
    await clickCommit(u);
    const dup = await screen.findByRole('alertdialog', { name: rv.dupTitle });
    await u.click(within(dup).getByRole('button', { name: rv.confirmBack }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await clickCommit(u);
    await u.click(
      within(await screen.findByRole('alertdialog', { name: rv.dupTitle })).getByRole('button', {
        name: rv.dupRun,
      }),
    );
    await runDialog(u);
    expect(await screen.findByRole('heading', { name: m.done.heading(199) })).toBeInTheDocument();
    expect(api.calls('POST', COMMIT_PATH)).toHaveLength(1);
  });

  it('409 IMPORT_IN_PROGRESS：ほかの取り込みを処理中の文言。もう一度確定できる', async () => {
    const { user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => problemResponse(409, 'IMPORT_IN_PROGRESS'),
    });
    await clickCommit(u);
    await runDialog(u);
    expect(await screen.findByRole('alert')).toHaveTextContent(rv.inProgress);
    expect(screen.getByRole('button', { name: rv.commit })).toBeEnabled();
  });

  it('409 IMPORT_STALE：設定が変わったため取り込めなかった旨と、［ファイルを選び直す］', async () => {
    const { router, user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => problemResponse(409, 'IMPORT_STALE'),
    });
    await clickCommit(u);
    await runDialog(u);
    expect(await screen.findByRole('alert')).toHaveTextContent(rv.stale);
    await u.click(screen.getByRole('button', { name: rv.reselectFile }));
    await waitFor(() => expect(router.state.location.pathname).toBe(START));
  });

  it('409 VERSION_CONFLICT：競合ダイアログ（共通部品）。［最新を読み込む］で取り直す', async () => {
    const { api, user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => problemResponse(409, 'VERSION_CONFLICT'),
    });
    await clickCommit(u);
    await runDialog(u);
    const conflict = await screen.findByRole('alertdialog', {
      name: messages.common.conflict.title,
    });
    expect(conflict).toHaveTextContent(m.review.conflictOperation);
    const before = api.calls('GET', `/csv-imports/${IMPORT_ID}`).length;
    await u.click(within(conflict).getByRole('button', { name: messages.common.conflict.reload }));
    await waitFor(() =>
      expect(api.calls('GET', `/csv-imports/${IMPORT_ID}`).length).toBeGreaterThan(before),
    );
  });

  it('400 IMPORT_MAPPING_INCOMPLETE：対応付けが済んでいない旨', async () => {
    const { user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => problemResponse(400, 'IMPORT_MAPPING_INCOMPLETE'),
    });
    await clickCommit(u);
    await runDialog(u);
    expect(await screen.findByRole('alert')).toHaveTextContent(rv.mappingIncomplete);
  });

  it('通信が途中で切れた：「結果を確認しています…」と状態を取り直し、分かるまで再度の確定を出さない。済んでいれば完了を出す', async () => {
    Object.assign(VERIFY, { intervalMs: 600, giveUpMs: 120_000 });
    let calls = 0;
    const { api, user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => {
        throw new TypeError('network');
      },
      [`GET /csv-imports/${IMPORT_ID}`]: () =>
        // 1回目は画面を開いたとき、2回目は確認の最初（まだ未確定）。3回目から確定済み
        ++calls <= 2 ? current : mapped({ status: 'committed' }),
    });
    await clickCommit(u);
    await runDialog(u);
    expect(await screen.findByText(rv.verifying)).toBeInTheDocument();
    // 結果が分かるまで［取り込みを確定］は押せない
    expect(screen.getByRole('button', { name: rv.commit })).toBeDisabled();
    expect(api.calls('POST', COMMIT_PATH)).toHaveLength(1);
    // 確認の結果（確定済み）→ 完了の表示
    await u.click(screen.getByRole('button', { name: rv.verifyNow }));
    expect(await screen.findByRole('heading', { name: m.done.heading(199) })).toBeInTheDocument();
    expect(api.calls('POST', COMMIT_PATH)).toHaveLength(1);
  });

  it('通信が切れた後：打ち切りの時間（giveUpMs）が過ぎるまでは「確定されませんでした」と出さない（RV5-006）', async () => {
    // サーバーの確定の最大時間（90 秒）より長い
    expect(VERIFY.giveUpMs).toBeGreaterThan(90_000);
    Object.assign(VERIFY, { intervalMs: 20, giveUpMs: 400 });
    const { user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => {
        throw new TypeError('network');
      },
    });
    await clickCommit(u);
    await runDialog(u);
    expect(await screen.findByText(rv.verifying)).toBeInTheDocument();
    // 何度か確認しても、時間が過ぎるまでは確認中のまま
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.getByText(rv.verifying)).toBeInTheDocument();
    expect(screen.queryByText(rv.notCommitted)).not.toBeInTheDocument();
    // 時間を過ぎたら確定できる状態に戻る
    expect(await screen.findByRole('alert', undefined, { timeout: 3000 })).toHaveTextContent(
      rv.notCommitted,
    );
  });

  it('通信が切れ、確認を重ねても未確定だった：確定できる状態に戻る', async () => {
    Object.assign(VERIFY, { intervalMs: 30, giveUpMs: 100 });
    const { user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => {
        throw new TypeError('network');
      },
    });
    await clickCommit(u);
    await runDialog(u);
    // 取り直した結果は validated のまま
    expect(await screen.findByRole('alert')).toHaveTextContent(rv.notCommitted);
    expect(screen.queryByText(rv.verifying)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: rv.commit })).toBeEnabled();
  });

  it('通信が切れた後、結果の取得そのものが失敗し続けても打ち切る：「結果を確認できませんでした」を出し、確定のボタンは出さない（RV5-020）', async () => {
    Object.assign(VERIFY, { intervalMs: 20, giveUpMs: 300 });
    let calls = 0;
    const { user: u } = setupCommit({
      [`POST ${COMMIT_PATH}`]: () => {
        throw new TypeError('network');
      },
      [`GET /csv-imports/${IMPORT_ID}`]: () => {
        // 1回目は画面を開いたとき。以降（結果の確認）は通信の失敗が続く
        if (++calls === 1) return current;
        throw new TypeError('network');
      },
    });
    await clickCommit(u);
    await runDialog(u);
    expect(await screen.findByText(rv.verifying)).toBeInTheDocument();
    expect(await screen.findByRole('alert', undefined, { timeout: 3000 })).toHaveTextContent(
      rv.verifyFailed,
    );
    expect(screen.queryByText(rv.verifying)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: rv.commit })).not.toBeInTheDocument();
    expect(screen.queryByText(rv.notCommitted)).not.toBeInTheDocument();
  });
});

describe('URL の取り込み（再読み込み・開き直し。設計 7.13.1）', () => {
  it('検査済みの取り込みを URL から続けられる（GET #60）', async () => {
    const { api } = setup(
      'admin',
      { [`GET /csv-imports/${IMPORT_ID}`]: () => summary() },
      AT_IMPORT,
    );
    expect(await screen.findByRole('heading', { name: rv.heading })).toBeInTheDocument();
    expect(api.calls('GET', `/csv-imports/${IMPORT_ID}`)).toHaveLength(1);
  });

  it('確定済みの取り込みを開いた：完了の表示（戻らない）。再確定の部品は出さない', async () => {
    setup(
      'admin',
      {
        [`GET /csv-imports/${IMPORT_ID}`]: () =>
          summary({
            status: 'committed',
            result: {
              created: { categories: 1, projects: 2, processes: 3, tasks: 150 },
              addedMembers: 2,
              createdProjects: [],
              excludedExampleRows: 1,
            },
          }),
      },
      AT_IMPORT,
    );
    // サーバーが返す確定の結果（result）を使う
    expect(await screen.findByRole('heading', { name: m.done.heading(150) })).toBeInTheDocument();
    expect(screen.getByText(m.done.addedMembers(2))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: rv.commit })).not.toBeInTheDocument();
  });

  it('期限切れ（409 IMPORT_EXPIRED）：24時間を過ぎた旨と、ファイルを選び直す入口', async () => {
    const { router, user: u } = setup(
      'admin',
      { [`GET /csv-imports/${IMPORT_ID}`]: () => problemResponse(409, 'IMPORT_EXPIRED') },
      AT_IMPORT,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(m.expired.body);
    await u.click(screen.getByRole('button', { name: m.expired.restart }));
    await waitFor(() => expect(router.state.location.pathname).toBe(START));
    expect(await screen.findByRole('heading', { name: up.heading })).toBeInTheDocument();
  });

  it('他の管理者の取り込み（404）・UUID でない識別子：見つからない旨。API は呼ばない', async () => {
    const { user: u } = setup(
      'admin',
      { [`GET /csv-imports/${OTHER_ID}`]: () => problemResponse(404, 'NOT_FOUND') },
      `${START}/${OTHER_ID}`,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(m.expired.notFound);
    cleanup();
    const { api } = setup('admin', {}, `${START}/..%2Fusers`);
    expect(await screen.findByRole('alert')).toHaveTextContent(m.expired.notFound);
    expect(api.requests.filter((r) => r.path.startsWith('/csv-imports'))).toHaveLength(0);
    void u;
  });

  it('取得の失敗（5xx）：［再読み込み］を出す', async () => {
    setup(
      'admin',
      { [`GET /csv-imports/${IMPORT_ID}`]: () => problemResponse(500, 'INTERNAL_ERROR') },
      AT_IMPORT,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(rv.loadFailed);
    expect(screen.getByRole('button', { name: messages.common.reload })).toBeInTheDocument();
  });
});

describe('① 入力破棄の確認', () => {
  it('選んだファイルを検査せずに画面を離れようとすると確認を出す。選んでいなければ出さない', async () => {
    const { router, user: u } = setup();
    await screen.findByRole('heading', { name: up.heading });
    await u.click(screen.getByRole('link', { name: messages.nav.tasks }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
    cleanup();

    const second = setup();
    await chooseFile(second.user, csvFile());
    await second.user.click(screen.getByRole('link', { name: messages.nav.tasks }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    await second.user.click(
      within(dialog).getByRole('button', { name: messages.common.discard.back }),
    );
    expect(second.router.state.location.pathname).toBe(START);
    expect(screen.getByText(up.selected('tasks.csv', SIZE))).toBeInTheDocument();
  });
});
