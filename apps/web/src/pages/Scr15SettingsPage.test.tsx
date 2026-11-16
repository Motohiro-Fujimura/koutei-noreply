import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { Role, SettingsResponse, SettingStatus } from '../shared';
import {
  enter,
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

const m = messages.settings;
const s = m.statuses;
const c = m.common;

function status(id: string, name: string, order: number, over: Partial<SettingStatus> = {}) {
  return { id, name, isDone: false, sortOrder: order, version: 1, taskCount: 0, ...over };
}

function settings(over: Partial<SettingsResponse> = {}): SettingsResponse {
  return {
    cursor: 1,
    today: '2026-11-14',
    statuses: [
      status('s1', '未対応', 1, { taskCount: 31 }),
      status('s2', '対応中', 2, { taskCount: 22 }),
      status('s3', '対応済み', 3, { taskCount: 9 }),
      status('s4', '確認済み', 4, { taskCount: 0 }),
      status('s5', '完了', 5, { taskCount: 80, isDone: true }),
    ],
    categories: [
      { id: 'c1', name: '新規開発', sortOrder: 1, version: 1, projectCount: 3 },
      { id: 'c2', name: '保守運用', sortOrder: 2, version: 1, projectCount: 0 },
      { id: 'c3', name: '改善提案', sortOrder: 3, version: 1, projectCount: 0 },
    ],
    dueSoonDays: { value: 3, version: 7 },
    ...over,
  };
}

function setup(role: Role = 'admin', routes: Record<string, ApiHandler> = {}) {
  const api = stubApi({
    'GET /auth/session': () => makeSession(role),
    'GET /settings': () => settings(),
    ...routes,
  });
  const utils = renderApp('/admin/settings');
  return { api, ...utils, user: userEvent.setup() };
}

interface BulkRow {
  id?: string;
  version?: number;
  name: string;
  isDone?: boolean;
}

/** PUT /settings/statuses・/categories（一括。RV2-002）：送られた全体を、そのまま新しい一覧として返す */
const bulkOk: ApiHandler = (req) => ({
  cursor: 5,
  items: (req.body as { items: BulkRow[] }).items.map((r, i) => ({
    id: r.id ?? `new-${i}`,
    name: r.name,
    isDone: r.isDone ?? false,
    sortOrder: i + 1,
    version: (r.version ?? 0) + 1,
  })),
});
const putBody = (api: ReturnType<typeof setup>['api'], path: string, n = 0) =>
  (api.calls('PUT', path)[n]?.body as { items: BulkRow[] } | undefined)?.items;
const ALL_STATUS_ROWS: BulkRow[] = [
  { id: 's1', version: 1, name: '未対応', isDone: false },
  { id: 's2', version: 1, name: '対応中', isDone: false },
  { id: 's3', version: 1, name: '対応済み', isDone: false },
  { id: 's4', version: 1, name: '確認済み', isDone: false },
  { id: 's5', version: 1, name: '完了', isDone: true },
];
const nameInput = (n: number) => screen.getByLabelText(s.nameLabel(n));

async function rename(u: ReturnType<typeof userEvent.setup>, n: number, text: string) {
  const input = nameInput(n);
  await u.clear(input);
  if (text !== '') await enter(u, input, text);
}

function conflictBody() {
  return {
    conflict: {
      resource: 'setting',
      id: 's1',
      deleted: false,
      currentVersion: 9,
      lastUpdatedBy: { id: 'u2', displayName: '管理者B' },
      lastUpdatedAt: '2026-11-14T10:32:00+09:00',
      current: null,
    },
  };
}

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

async function ready() {
  await screen.findByRole('heading', { level: 1, name: m.title });
  await screen.findByLabelText(s.nameLabel(1));
}

describe('SCR-15 システム設定：状態タブ', () => {
  it('並び順の番号・件数・色の見本（名前の文字つき）・説明を出す。使用中の削除は理由つきで無効', async () => {
    setup();
    await ready();
    expect(screen.getByRole('tab', { name: m.tabs.statuses })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const list = screen.getByRole('list', { name: s.listLabel });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent(s.taskCount(31));
    expect(rows[0]).toHaveTextContent('①');
    expect(
      within(rows[0] as HTMLElement).getByRole('img', { name: s.colorLabel(1) }),
    ).toHaveTextContent('灰');
    expect(
      within(rows[4] as HTMLElement).getByRole('img', { name: s.colorLabel(5) }),
    ).toHaveTextContent('緑');
    expect(screen.getByRole('checkbox', { name: s.doneLabel('完了') })).toBeChecked();
    expect(screen.getByText(s.colorNote)).toBeInTheDocument();
    expect(screen.getByText(s.doneNote)).toBeInTheDocument();

    const inUse = screen.getByRole('button', { name: c.removeLabel('未対応') });
    expect(inUse).toBeDisabled();
    expect(within(rows[0] as HTMLElement).getByText(s.inUse(31))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: c.removeLabel('確認済み') })).toBeEnabled();
  });

  it('名前を変えて［変更を保存］：変更の要約を確認し、PUT 1回（全体を順に・各行の版番号）を送る', async () => {
    const { api, user: u } = setup('admin', { 'PUT /settings/statuses': bulkOk });
    await ready();
    await rename(u, 2, '作業中');
    await u.click(screen.getByRole('button', { name: c.save }));
    const dialog = await screen.findByRole('alertdialog', { name: s.confirmTitle });
    expect(dialog).toHaveTextContent(s.confirmBody('名称変更 1件。'));
    expect(within(dialog).getByRole('button', { name: messages.auth.form.cancel })).toHaveFocus();
    await u.click(within(dialog).getByRole('button', { name: s.confirmRun }));
    expect(await screen.findByText(c.saved)).toBeInTheDocument();
    // 読み込んだ時点の設定の変更番号を baseCursor として送る
    expect(api.calls('PUT', '/settings/statuses')[0]?.body).toMatchObject({ baseCursor: 1 });
    expect(putBody(api, '/settings/statuses')).toEqual(
      ALL_STATUS_ROWS.map((r) => (r.id === 's2' ? { ...r, name: '作業中' } : r)),
    );
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(1);
    // 保存の応答を設定のキャッシュへ反映する（取り直しをしない）
    expect(api.calls('GET', '/settings')).toHaveLength(1);
    expect(nameInput(2)).toHaveValue('作業中');
    expect(screen.queryByText(c.unsaved)).not.toBeInTheDocument();
  });
  it('［やめる］：何も送らず、入力は残る', async () => {
    const { api, user: u } = setup();
    await ready();
    await rename(u, 2, '作業中');
    await u.click(screen.getByRole('button', { name: c.save }));
    const dialog = await screen.findByRole('alertdialog', { name: s.confirmTitle });
    await u.click(within(dialog).getByRole('button', { name: messages.auth.form.cancel }));
    expect(nameInput(2)).toHaveValue('作業中');
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
  });

  it('削除：下書きで行を消し、保存の PUT から外す（外した行が削除される）。要約に「削除 1件」', async () => {
    const { api, user: u } = setup('admin', { 'PUT /settings/statuses': bulkOk });
    await ready();
    await u.click(screen.getByRole('button', { name: c.removeLabel('確認済み') }));
    expect(screen.queryByLabelText(s.nameLabel(5))).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: c.save }));
    const dialog = await screen.findByRole('alertdialog', { name: s.confirmTitle });
    expect(dialog).toHaveTextContent('削除 1件');
    await u.click(within(dialog).getByRole('button', { name: s.confirmRun }));
    expect(await screen.findByText(c.saved)).toBeInTheDocument();
    expect(putBody(api, '/settings/statuses')?.map((r) => r.id)).toEqual(['s1', 's2', 's3', 's5']);
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(1);
  });
  it('追加：［＋状態を追加］で末尾に行。保存の PUT に id・version のない行として入る', async () => {
    const { api, user: u } = setup('admin', { 'PUT /settings/statuses': bulkOk });
    await ready();
    await u.click(screen.getByRole('button', { name: s.add }));
    await rename(u, 6, 'レビュー待ち');
    await u.click(screen.getByRole('button', { name: c.save }));
    const dialog = await screen.findByRole('alertdialog', { name: s.confirmTitle });
    expect(dialog).toHaveTextContent('追加 1件');
    await u.click(within(dialog).getByRole('button', { name: s.confirmRun }));
    expect(await screen.findByText(c.saved)).toBeInTheDocument();
    expect(putBody(api, '/settings/statuses')?.[5]).toEqual({
      name: 'レビュー待ち',
      isDone: false,
    });
    expect(putBody(api, '/settings/statuses')).toHaveLength(6);
  });
  it('並べ替え：［↑］で色の見本も入れ替わる。保存の PUT に全状態を新しい順で送る', async () => {
    const { api, user: u } = setup('admin', { 'PUT /settings/statuses': bulkOk });
    await ready();
    await u.click(screen.getByRole('button', { name: c.upLabel('対応中') }));
    expect(nameInput(1)).toHaveValue('対応中');
    expect(nameInput(2)).toHaveValue('未対応');
    await u.click(screen.getByRole('button', { name: c.save }));
    const dialog = await screen.findByRole('alertdialog', { name: s.confirmTitle });
    expect(dialog).toHaveTextContent('並べ替え');
    await u.click(within(dialog).getByRole('button', { name: s.confirmRun }));
    await waitFor(() => expect(api.calls('PUT', '/settings/statuses')).toHaveLength(1));
    expect(putBody(api, '/settings/statuses')?.map((r) => r.id)).toEqual([
      's2',
      's1',
      's3',
      's4',
      's5',
    ]);
  });
  it('ドラッグ：つまみを別の行へ落として並べ替える（下書き）', async () => {
    const { user: u } = setup();
    await ready();
    const dataTransfer = { setData: () => undefined, effectAllowed: '' };
    fireEvent.dragStart(screen.getByTestId('status-handle-0'), { dataTransfer });
    const target = screen.getAllByRole('listitem')[2] as HTMLElement;
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    expect(nameInput(1)).toHaveValue('対応中');
    expect(nameInput(3)).toHaveValue('未対応');
    await u.click(screen.getByRole('button', { name: c.revert }));
    await u.click(await screen.findByRole('button', { name: messages.common.discard.run }));
    expect(nameInput(1)).toHaveValue('未対応');
  });

  it('入力チェック：空・重複・31文字・完了扱いなし。送信せず、まとめと項目の下に出す', async () => {
    const { api, user: u } = setup();
    await ready();
    await rename(u, 1, '');
    await rename(u, 2, '未対応と同じ');
    await rename(u, 3, 'あ'.repeat(31));
    await rename(u, 4, '未対応と同じ');
    await u.click(screen.getByRole('checkbox', { name: s.doneLabel('完了') }));
    await u.click(screen.getByRole('button', { name: c.save }));
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.auth.form.summary(4));
    for (const text of [s.required, s.long, s.duplicate, s.doneRequired]) {
      expect(screen.getAllByText(new RegExp(text)).length).toBeGreaterThan(0);
    }
    expect(nameInput(1)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
  });

  it('個数の範囲：10個で［追加］を無効にして理由。2個で［削除］を無効にして理由', async () => {
    const ten = Array.from({ length: 10 }, (_, i) =>
      status(`t${i}`, `状態${i}`, i + 1, { isDone: i === 9 }),
    );
    setup('admin', { 'GET /settings': () => settings({ statuses: ten }) });
    await ready();
    expect(screen.getByRole('button', { name: s.add })).toBeDisabled();
    expect(screen.getByText(s.addMax)).toBeInTheDocument();
    vi.unstubAllGlobals();
    cleanup();

    const two = [status('a', 'はじめ', 1), status('b', 'おわり', 2, { isDone: true })];
    setup('admin', { 'GET /settings': () => settings({ statuses: two }) });
    const removes = await screen.findAllByRole('button', { name: /を削除$/ });
    expect(removes.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: c.removeLabel('はじめ') })).toBeDisabled();
    expect(screen.getAllByText(s.minReason).length).toBeGreaterThanOrEqual(2);
  });

  it('競合（409）：他の管理者の名前・時刻を示し、［最新を読み込む］で下書きを最新にする', async () => {
    let latest = settings();
    const { user: u } = setup('admin', {
      'GET /settings': () => latest,
      'PUT /settings/statuses': () => {
        latest = settings({
          statuses: [
            status('s1', '未対応', 1, { taskCount: 31, version: 9 }),
            ...latest.statuses.slice(1),
          ],
        });
        return problemResponse(409, 'VERSION_CONFLICT', conflictBody());
      },
    });
    await ready();
    await rename(u, 2, '作業中');
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    expect(dialog).toHaveTextContent('管理者B さんが 2026/11/14 10:32 に設定を更新しました。');
    expect(
      within(dialog).getByRole('button', { name: messages.common.conflict.reload }),
    ).toHaveFocus();
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.reload }));
    await waitFor(() => expect(nameInput(2)).toHaveValue('対応中'));
    expect(screen.queryByText(c.unsaved)).not.toBeInTheDocument();
  });
  it('競合で［閉じる］：変えた項目は残し、変えていない項目と版番号は最新にする（他の人の変更を上書きしない）', async () => {
    let first = true;
    let latest = settings();
    const { api, user: u } = setup('admin', {
      'GET /settings': () => latest,
      'PUT /settings/statuses': (req) => {
        if (first) {
          first = false;
          // 他の管理者が、1番目の名前を変えた（版 1→4）
          latest = settings({
            statuses: latest.statuses.map((x) =>
              x.id === 's1' ? { ...x, name: '他の人の名前', version: 4 } : x,
            ),
          });
          return problemResponse(409, 'VERSION_CONFLICT', conflictBody());
        }
        return bulkOk(req);
      },
    });
    await ready();
    await rename(u, 2, '作業中');
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.keep }));
    await waitFor(() => expect(nameInput(1)).toHaveValue('他の人の名前'));
    expect(nameInput(2)).toHaveValue('作業中');
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    await waitFor(() => expect(api.calls('PUT', '/settings/statuses')).toHaveLength(2));
    expect(putBody(api, '/settings/statuses', 1)?.slice(0, 2)).toEqual([
      { id: 's1', version: 4, name: '他の人の名前', isDone: false },
      { id: 's2', version: 1, name: '作業中', isDone: false },
    ]);
  });
  it('名前の重複（409 DUPLICATE_VALUE。重複した行ごとの items[i].name）：何も反映せず、その行の下に出し、入力は残す（RV2-015）', async () => {
    const { api, user: u } = setup('admin', {
      'PUT /settings/statuses': () =>
        problemResponse(409, 'DUPLICATE_VALUE', {
          errors: [
            { field: 'items[1].name', code: 'DUPLICATE', message: 'dup' },
            { field: 'items[2].name', code: 'DUPLICATE', message: 'dup' },
          ],
        }),
    });
    await ready();
    await rename(u, 2, '他で使用');
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    expect((await screen.findAllByText(new RegExp(s.duplicate))).length).toBeGreaterThan(0);
    expect(screen.getByText(c.nothingApplied)).toBeInTheDocument();
    expect(nameInput(2)).toHaveValue('他で使用');
    expect(nameInput(2)).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls('PUT', '/settings/statuses')).toHaveLength(1);
  });

  it('競合で［閉じる］：自分が削除した行を他の人が変更していたら、次の保存の前に一覧の上で知らせる（RV2-016(b)）', async () => {
    let first = true;
    let latest = settings();
    const { api, user: u } = setup('admin', {
      'GET /settings': () => latest,
      'PUT /settings/statuses': (req) => {
        if (first) {
          first = false;
          // 他の管理者が、4番目（利用者が削除しようとしている行）の名前を変えた
          latest = settings({
            statuses: latest.statuses.map((x) =>
              x.id === 's4' ? { ...x, name: '他の人が直した名前', version: 3 } : x,
            ),
          });
          return problemResponse(409, 'VERSION_CONFLICT', conflictBody());
        }
        return bulkOk(req);
      },
    });
    await ready();
    await u.click(screen.getByRole('button', { name: c.removeLabel('確認済み') }));
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.keep }));
    expect(await screen.findByText(c.deletedChanged('他の人が直した名前'))).toBeInTheDocument();
    // 削除のまま残っている（行は下書きに戻らない）
    expect(screen.queryByDisplayValue('他の人が直した名前')).not.toBeInTheDocument();
    expect(api.calls('PUT', '/settings/statuses')).toHaveLength(1);
  });
  it('競合で［閉じる］：削除した行を他の人が変えていなければ、知らせない', async () => {
    let first = true;
    const { user: u } = setup('admin', {
      'PUT /settings/statuses': () => {
        first = false;
        return problemResponse(409, 'VERSION_CONFLICT', conflictBody());
      },
    });
    await ready();
    await u.click(screen.getByRole('button', { name: c.removeLabel('確認済み') }));
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.keep }));
    await waitFor(() => expect(first).toBe(false));
    expect(screen.queryByText(c.deletedChangedTitle, { exact: false })).not.toBeInTheDocument();
  });

  it('名前の入れ替え（A↔B）も1回の PUT で送る', async () => {
    const { api, user: u } = setup('admin', { 'PUT /settings/statuses': bulkOk });
    await ready();
    await rename(u, 1, '対応中');
    await rename(u, 2, '未対応');
    await u.click(screen.getByRole('button', { name: c.save }));
    // 入れ替えは重複ではない
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    expect(await screen.findByText(c.saved)).toBeInTheDocument();
    expect(putBody(api, '/settings/statuses')?.slice(0, 2)).toMatchObject([
      { id: 's1', name: '対応中' },
      { id: 's2', name: '未対応' },
    ]);
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(1);
  });

  it('サーバーが完了扱いなし（409 STATUS_DONE_REQUIRED）で拒否したら、何も反映せず下書きを残す', async () => {
    const { api, user: u } = setup('admin', {
      'PUT /settings/statuses': () => problemResponse(409, 'STATUS_DONE_REQUIRED'),
    });
    await ready();
    await rename(u, 1, '直した名前');
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    expect(await screen.findByText(new RegExp(s.doneRequired))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(c.nothingApplied))).toBeInTheDocument();
    expect(nameInput(1)).toHaveValue('直した名前');
    expect(api.calls('PUT', '/settings/statuses')).toHaveLength(1);
  });

  it('見えない文字（400 INVALID_FORMAT）：「表示されない文字（制御文字）が含まれています」を行の下に出す', async () => {
    const { user: u } = setup('admin', {
      'PUT /settings/statuses': () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'items[0].name', code: 'INVALID_FORMAT', message: 'x' }],
        }),
    });
    await ready();
    await rename(u, 1, '直した');
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    expect(
      (await screen.findAllByText(new RegExp(messages.common.invalidChars))).length,
    ).toBeGreaterThan(0);
  });

  it('名前は前後の空白だけ除いて送る（NFKC は重複の判定だけ）。幅だけの変更も送る', async () => {
    const { api, user: u } = setup('admin', {
      'GET /settings': () =>
        settings({
          statuses: [status('s1', 'ABC', 1), status('s2', '完了', 2, { isDone: true })],
        }),
      'PUT /settings/statuses': bulkOk,
    });
    await ready();
    await rename(u, 1, '　ＡＢＣ　');
    await u.click(screen.getByRole('button', { name: c.save }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: s.confirmTitle })).getByRole('button', {
        name: s.confirmRun,
      }),
    );
    await screen.findByText(c.saved);
    expect(putBody(api, '/settings/statuses')?.[0]?.name).toBe('ＡＢＣ');
  });

  it('全角と半角の同じ名前は重複として送信前に止める', async () => {
    const { api, user: u } = setup('admin', {
      'GET /settings': () =>
        settings({
          statuses: [status('s1', 'ABC', 1), status('s2', '完了', 2, { isDone: true })],
        }),
    });
    await ready();
    await rename(u, 2, 'ＡＢＣ');
    await u.click(screen.getByRole('button', { name: c.save }));
    expect((await screen.findAllByText(new RegExp(s.duplicate))).length).toBeGreaterThan(0);
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
  });

  it('［元に戻す］：変更があるときだけ押せて、破棄の確認のあと保存済みの値へ戻す', async () => {
    const { user: u } = setup();
    await ready();
    expect(screen.getByRole('button', { name: c.revert })).toBeDisabled();
    await rename(u, 1, '変更');
    expect(screen.getByText(c.unsaved)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: c.revert }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.discard.back }));
    expect(nameInput(1)).toHaveValue('変更');
    await u.click(screen.getByRole('button', { name: c.revert }));
    await u.click(
      within(
        await screen.findByRole('alertdialog', { name: messages.common.discard.title }),
      ).getByRole('button', { name: messages.common.discard.run }),
    );
    expect(nameInput(1)).toHaveValue('未対応');
  });

  it('未保存の入力があるタブに文字の目印。別の画面へ移る操作で破棄の確認', async () => {
    const { user: u, router } = setup();
    await ready();
    await rename(u, 1, '変更');
    expect(
      screen.getByRole('tab', { name: new RegExp(`${m.tabs.statuses}.*${c.unsaved}`) }),
    ).toBeInTheDocument();
    await u.click(screen.getByRole('link', { name: messages.nav.tasks }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    expect(router.state.location.pathname).toBe('/admin/settings');
    await u.click(within(dialog).getByRole('button', { name: messages.common.discard.back }));
    expect(nameInput(1)).toHaveValue('変更');
    await u.click(screen.getByRole('link', { name: messages.nav.tasks }));
    await u.click(
      within(
        await screen.findByRole('alertdialog', { name: messages.common.discard.title }),
      ).getByRole('button', { name: messages.common.discard.run }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
  });

  it('変更がなければ、別の画面へ確認なしで移れる', async () => {
    const { user: u, router } = setup();
    await ready();
    await u.click(screen.getByRole('link', { name: messages.nav.tasks }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
  });
});

describe('SCR-15 システム設定：区分タブ', () => {
  const cat = c;
  const k = m.categories;
  async function openCategories(u: ReturnType<typeof userEvent.setup>) {
    await ready();
    await u.click(screen.getByRole('tab', { name: m.tabs.categories }));
  }

  it('使用中のプロジェクト数。使用中の削除は理由つきで無効', async () => {
    const { user: u } = setup();
    await openCategories(u);
    const list = screen.getByRole('list', { name: k.listLabel });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getByText(k.projectCount(3))).toBeInTheDocument();
    expect(within(list).getByText(k.inUse(3))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: cat.removeLabel('新規開発') })).toBeDisabled();
    expect(screen.getByRole('button', { name: cat.removeLabel('保守運用') })).toBeEnabled();
    expect(screen.getByText(k.csvNote)).toBeInTheDocument();
  });

  it('追加・名前の変更・削除を保存：確認なしで、PUT 1回（全体を順に）', async () => {
    const { api, user: u } = setup('admin', { 'PUT /settings/categories': bulkOk });
    await openCategories(u);
    await u.click(screen.getByRole('button', { name: cat.removeLabel('改善提案') }));
    await u.click(screen.getByRole('button', { name: k.add }));
    await u.clear(screen.getByLabelText(k.nameLabel(3)));
    await enter(u, screen.getByLabelText(k.nameLabel(3)), '研究');
    await u.clear(screen.getByLabelText(k.nameLabel(2)));
    await enter(u, screen.getByLabelText(k.nameLabel(2)), '運用');
    await u.click(screen.getByRole('button', { name: cat.save }));
    expect(await screen.findByText(cat.saved)).toBeInTheDocument();
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(1);
    expect(putBody(api, '/settings/categories')).toEqual([
      { id: 'c1', version: 1, name: '新規開発' },
      { id: 'c2', version: 1, name: '運用' },
      { name: '研究' },
    ]);
  });
  it('入力チェック：空（50文字超・重複）を送信前に止める', async () => {
    const { api, user: u } = setup();
    await openCategories(u);
    await u.clear(screen.getByLabelText(k.nameLabel(1)));
    await u.clear(screen.getByLabelText(k.nameLabel(2)));
    await enter(u, screen.getByLabelText(k.nameLabel(2)), '重複');
    await u.clear(screen.getByLabelText(k.nameLabel(3)));
    await enter(u, screen.getByLabelText(k.nameLabel(3)), '重複');
    await u.click(screen.getByRole('button', { name: k.add }));
    await u.clear(screen.getByLabelText(k.nameLabel(4)));
    await enter(u, screen.getByLabelText(k.nameLabel(4)), 'あ'.repeat(51));
    await u.click(screen.getByRole('button', { name: cat.save }));
    for (const text of [k.required, k.long, k.duplicate]) {
      expect((await screen.findAllByText(new RegExp(text))).length).toBeGreaterThan(0);
    }
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
  });

  it('区分が0件：「区分がありません。」と［＋区分を追加］', async () => {
    const { user: u } = setup('admin', { 'GET /settings': () => settings({ categories: [] }) });
    await openCategories(u);
    expect(screen.getByText(k.empty)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: k.add })).toBeEnabled();
  });
});

describe('SCR-15 システム設定：期限間近タブ', () => {
  const d = m.dueSoon;
  async function open(u: ReturnType<typeof userEvent.setup>) {
    await ready();
    await u.click(screen.getByRole('tab', { name: m.tabs.dueSoon }));
    return screen.getByLabelText(d.label);
  }

  it('例の文は入力に合わせて変わる（今日 11/14・3日なら 11/17 まで。0日は当日だけ）', async () => {
    const { user: u } = setup();
    const input = await open(u);
    expect(input).toHaveValue('3');
    expect(screen.getByText(d.example(3, '11/14', '11/17'))).toBeInTheDocument();
    await u.clear(input);
    await enter(u, input, '0');
    expect(screen.getByText(d.example(0, '', ''))).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: d.plus }));
    expect(input).toHaveValue('1');
    await u.click(screen.getByRole('button', { name: d.minus }));
    await u.click(screen.getByRole('button', { name: d.minus }));
    expect(input).toHaveValue('0');
  });

  it('0〜14の整数だけ。範囲外・小数・空は送信前に止める', async () => {
    const { api, user: u } = setup();
    const input = await open(u);
    for (const bad of ['15', '-1', '2.5', 'abc', '']) {
      await u.clear(input);
      if (bad !== '') await enter(u, input, bad);
      await u.click(screen.getByRole('button', { name: c.save }));
      expect((await screen.findAllByText(new RegExp(d.invalid))).length).toBeGreaterThan(0);
    }
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
    // 上限・下限で［＋］［−］は止まる
    await u.clear(input);
    await enter(u, input, '14');
    await u.click(screen.getByRole('button', { name: d.plus }));
    expect(input).toHaveValue('14');
  });

  it('全角の数字は半角に直して保存：PATCH に版番号と値', async () => {
    const { api, user: u } = setup('admin', {
      'PATCH /settings/due-soon-days': () => ({ value: 5, version: 8 }),
    });
    const input = await open(u);
    await u.clear(input);
    await enter(u, input, '５');
    await u.click(screen.getByRole('button', { name: c.save }));
    expect(await screen.findByText(c.saved)).toBeInTheDocument();
    expect(api.calls('PATCH', '/settings/due-soon-days')[0]?.body).toEqual({
      version: 7,
      value: 5,
    });
  });

  it('保存の応答を設定のキャッシュへ反映する。そのあとの取り直しが失敗しても「保存しました」のまま（RV2-009）', async () => {
    let n = 0;
    const { user: u } = setup('admin', {
      'GET /settings': () => (++n === 1 ? settings() : problemResponse(500, 'INTERNAL_ERROR')),
      'PATCH /settings/due-soon-days': () => ({ value: 5, version: 8 }),
    });
    const input = await open(u);
    await u.clear(input);
    await enter(u, input, '5');
    await u.click(screen.getByRole('button', { name: c.save }));
    expect(await screen.findByText(c.saved)).toBeInTheDocument();
    await waitFor(() => expect(n).toBeGreaterThanOrEqual(2));
    expect(input).toHaveValue('5');
    expect(screen.queryByText(c.unsaved)).not.toBeInTheDocument();
    expect(screen.queryByText(messages.error.server.body)).not.toBeInTheDocument();
  });

  it('競合で［閉じる］：入力は残し、版番号は最新にする', async () => {
    let first = true;
    let latest = settings();
    const { api, user: u } = setup('admin', {
      'GET /settings': () => latest,
      'PATCH /settings/due-soon-days': () => {
        if (first) {
          first = false;
          latest = settings({ dueSoonDays: { value: 10, version: 9 } });
          return problemResponse(409, 'VERSION_CONFLICT', conflictBody());
        }
        return { value: 5, version: 10 };
      },
    });
    const input = await open(u);
    await u.clear(input);
    await enter(u, input, '5');
    await u.click(screen.getByRole('button', { name: c.save }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.keep }));
    expect(input).toHaveValue('5');
    // 他の人も変えていた（最新：10日）ので、上書きの注意を出す
    expect(await screen.findByText(/他の人も変更しました（最新：10日）/)).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/settings').length).toBeGreaterThanOrEqual(2));
    await u.click(screen.getByRole('button', { name: c.save }));
    await waitFor(() => expect(api.calls('PATCH', '/settings/due-soon-days')).toHaveLength(2));
    expect(api.calls('PATCH', '/settings/due-soon-days')[1]?.body).toEqual({
      version: 9,
      value: 5,
    });
  });

  it('競合（409）：ダイアログ。［最新を読み込む］で最新の値にする', async () => {
    let latest = settings();
    const { user: u } = setup('admin', {
      'GET /settings': () => latest,
      'PATCH /settings/due-soon-days': () => {
        latest = settings({ dueSoonDays: { value: 10, version: 9 } });
        return problemResponse(409, 'VERSION_CONFLICT', conflictBody());
      },
    });
    const input = await open(u);
    await u.clear(input);
    await enter(u, input, '5');
    await u.click(screen.getByRole('button', { name: c.save }));
    const dialog = await screen.findByRole('alertdialog', { name: messages.common.conflict.title });
    await u.click(within(dialog).getByRole('button', { name: messages.common.conflict.reload }));
    await waitFor(() => expect(screen.getByLabelText(d.label)).toHaveValue('10'));
  });
});

describe('SCR-15 システム設定：状態の表し方', () => {
  it('担当者は SCR-E「権限なし」。スマートフォンは「PC で操作してください」', async () => {
    setup('member');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.forbidden.title }),
    ).toBeInTheDocument();
    vi.unstubAllGlobals();
    cleanup();
    setPhone(true);
    setup('admin');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.pcOnly.title }),
    ).toBeInTheDocument();
  });

  it('読み込み中は骨組み。取得の失敗はエラーのカードと［再読み込み］', async () => {
    let n = 0;
    const { user: u } = setup('admin', {
      'GET /settings': () =>
        ++n <= 2 ? problemResponse(500, 'INTERNAL_ERROR', { requestId: 'rq-15' }) : settings(),
    });
    expect(await screen.findByText(m.loadFailed)).toBeInTheDocument();
    expect(screen.getByText('rq-15')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: messages.common.reload }));
    expect(await screen.findByLabelText(s.nameLabel(1))).toBeInTheDocument();
  });
});
