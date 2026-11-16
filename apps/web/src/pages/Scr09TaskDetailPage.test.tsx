import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { Role } from '../shared';
import {
  baseRoutes,
  conflictBody,
  listBody,
  PID,
  S2,
  S4,
  task,
  TID,
  U1,
} from '../test/taskFixtures';
import {
  enter,
  jsonResponse,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

const t = messages.tasks.detail;
const c = t.cmp;

function setup(role: Role, routes: Record<string, ApiHandler> = {}, path = `/tasks/${TID}`) {
  const api = stubApi({
    ...baseRoutes(role),
    [`GET /tasks/${TID}`]: () => task(),
    'GET /tasks': () => listBody([]),
    ...routes,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}

async function ready() {
  await screen.findByLabelText(`${t.label.name}${messages.common.requiredMark}`);
}
const nameInput = () => input(t.label.name, true);
const input = (label: string, required = false) =>
  screen.getByLabelText(required ? `${label}${messages.common.requiredMark}` : label, {
    exact: true,
  });

async function replace(u: ReturnType<typeof userEvent.setup>, el: HTMLElement, text: string) {
  await u.clear(el);
  if (text !== '') await enter(u, el, text);
}

beforeEach(() => setPhone(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SCR-09 タスク詳細・編集', () => {
  it('取得した内容を入力欄に出し、予実差異と登録・最終更新を示す', async () => {
    setup('member');
    await ready();
    expect(nameInput()).toHaveValue('設計レビューの実施');
    expect(input(t.label.plannedHours)).toHaveValue('8.00');
    expect(input(t.label.actualStartAt)).toHaveValue('2026-11-10T09:00');
    expect(
      screen.getByRole('img', { name: messages.tasks.variance.short('-4.50') }),
    ).toHaveTextContent('-4.50h ▼');
    expect(screen.getByText(/担当者B/, { selector: 'bdi' })).toBeInTheDocument();
    // 変更履歴のタブ（#39。インクリメント4）。中身は Scr09TaskDetailPage.history.test.tsx
    expect(screen.getByRole('tab', { name: /変更履歴/ })).toBeInTheDocument();
  });

  it('保存：変えた項目だけを版番号つきで PATCH し、一覧へ戻る', async () => {
    const { api, user: u } = setup('member', {
      [`PATCH /tasks/${TID}`]: () => task({ version: 6, name: '新しい名前' }),
    });
    await ready();
    await replace(u, nameInput(), '新しい名前');
    await u.click(screen.getByRole('button', { name: t.save }));
    await waitFor(() => expect(api.calls('PATCH', `/tasks/${TID}`)).toHaveLength(1));
    expect(api.calls('PATCH', `/tasks/${TID}`)[0]?.body).toEqual({
      version: 5,
      name: '新しい名前',
    });
    expect(await screen.findByText(t.saved)).toBeInTheDocument();
    await screen.findByRole('heading', { name: messages.tasks.list.title });
  });

  it('完了扱いの状態を選ぶと進捗率が100になり、案内を出す', async () => {
    const { user: u } = setup('member');
    await ready();
    await u.selectOptions(input(t.label.statusId, true), S4);
    expect(input(t.label.progress)).toHaveValue('100');
    expect(screen.getByText(t.doneProgress)).toBeInTheDocument();
  });

  it('入力の誤り：まとめと項目の下に出し、送信しない', async () => {
    const { api, user: u } = setup('member');
    await ready();
    await replace(u, nameInput(), '');
    await replace(u, input(t.label.plannedHours), '1.234');
    await u.click(screen.getByRole('button', { name: t.save }));
    expect((await screen.findAllByText(t.required.name)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(t.hoursScale('予定工数')).length).toBeGreaterThan(0);
    expect(api.calls('PATCH', `/tasks/${TID}`)).toHaveLength(0);
  });

  it('予定工数・実工数を変えると予実差異をその場で更新する', async () => {
    const { user: u } = setup('member');
    await ready();
    await replace(u, input(t.label.actualHours), '10');
    expect(
      screen.getByRole('img', { name: messages.tasks.variance.over('+2.00') }),
    ).toBeInTheDocument();
  });

  it('閲覧者：読み取り専用（保存・削除を出さない）', async () => {
    setup('viewer');
    expect(await screen.findByText(t.readOnlyBand)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.save })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.delete })).not.toBeInTheDocument();
    expect(screen.getByText('設計レビューの実施')).toBeInTheDocument();
  });

  it('アーカイブ中のプロジェクトのタスクは全員が読み取り専用', async () => {
    stubApi({
      ...baseRoutes('admin'),
      [`GET /tasks/${TID}`]: () =>
        task({
          project: {
            id: PID,
            name: '基幹システム更新',
            isArchived: true,
            category: { id: 'c1', name: '新規開発' },
          },
        }),
    });
    renderApp(`/tasks/${TID}`);
    expect(await screen.findByText(t.archivedBand)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.save })).not.toBeInTheDocument();
  });

  it('存在しない・参照できないタスク（404）はエラー表示。UUID でない ID は API を呼ばない', async () => {
    setup('member', { [`GET /tasks/${TID}`]: () => problemResponse(404, 'NOT_FOUND') });
    expect(await screen.findByText(messages.error.notFound.title)).toBeInTheDocument();
    cleanup();
    const { api } = setup('member', {}, '/tasks/not-a-uuid');
    expect(await screen.findByText(messages.error.notFound.title)).toBeInTheDocument();
    expect(api.requests.filter((r) => r.path.startsWith('/tasks/'))).toHaveLength(0);
  });

  it('削除（管理者）：確認のあと DELETE ?version=、担当者には削除ボタンを出さない', async () => {
    const { api, user: u } = setup('admin', {
      [`DELETE /tasks/${TID}`]: () => new Response(null, { status: 204 }),
    });
    await ready();
    await u.click(screen.getByRole('button', { name: t.delete }));
    const dialog = await screen.findByRole('alertdialog', { name: t.deleteTitle });
    expect(dialog).toHaveTextContent(t.deleteBody('設計レビューの実施'));
    await u.click(within(dialog).getByRole('button', { name: t.deleteRun }));
    await waitFor(() => expect(api.calls('DELETE', `/tasks/${TID}`)).toHaveLength(1));
    expect(api.calls('DELETE', `/tasks/${TID}`)[0]?.query.get('version')).toBe('5');
    expect(await screen.findByText(t.deleted)).toBeInTheDocument();
  });
  it('担当者には削除ボタンを出さない', async () => {
    setup('member');
    await ready();
    expect(screen.queryByRole('button', { name: t.delete })).not.toBeInTheDocument();
  });

  it('登録：URL の status・project を初期値にして POST（空の項目は送らない）', async () => {
    const { api, user: u } = setup(
      'member',
      { 'POST /tasks': () => jsonResponse(task({ id: 'new-id' }), { status: 201 }) },
      `/tasks/new?status=${S2}&project=${PID}`,
    );
    await ready();
    expect(input(t.label.statusId, true)).toHaveValue(S2);
    expect(input(t.label.projectId, true)).toHaveValue(PID);
    await enter(u, nameInput(), '新しいタスク');
    await u.click(screen.getByRole('button', { name: t.save }));
    await waitFor(() => expect(api.calls('POST', '/tasks')).toHaveLength(1));
    expect(api.calls('POST', '/tasks')[0]?.body).toEqual({
      name: '新しいタスク',
      projectId: PID,
      statusId: S2,
      progress: 0,
    });
    expect(screen.queryByRole('tab', { name: /変更履歴/ })).not.toBeInTheDocument();
  });

  it('登録でプロジェクトを選び直すと、担当者を空にして選び直しを促す', async () => {
    const { user: u } = setup('member', {}, `/tasks/new?project=${PID}`);
    await ready();
    await waitFor(() =>
      expect(
        within(input(t.label.plannedAssigneeId)).getByRole('option', { name: '担当者A' }),
      ).toBeInTheDocument(),
    );
    await u.selectOptions(input(t.label.plannedAssigneeId), U1);
    await u.selectOptions(input(t.label.projectId, true), '');
    await u.selectOptions(input(t.label.projectId, true), PID);
    expect(screen.getByText(t.projectChanged)).toBeInTheDocument();
    expect(input(t.label.plannedAssigneeId)).toHaveValue('');
  });

  it('サーバーの入力の誤り（400）を項目の下に出し、値は消さない', async () => {
    const { user: u } = setup('member', {
      [`PATCH /tasks/${TID}`]: () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'plannedAssigneeId', code: 'NOT_A_MEMBER', message: 'x' }],
        }),
    });
    await ready();
    await replace(u, nameInput(), '別の名前');
    await u.click(screen.getByRole('button', { name: t.save }));
    expect((await screen.findAllByText(t.badAssignee)).length).toBeGreaterThan(0);
    expect(nameInput()).toHaveValue('別の名前');
  });

  it('アーカイブされた（409 PROJECT_ARCHIVED）・権限がなくなった（403）', async () => {
    const { user: u } = setup('member', {
      [`PATCH /tasks/${TID}`]: () => problemResponse(403, 'FORBIDDEN'),
    });
    await ready();
    await replace(u, nameInput(), 'x');
    await u.click(screen.getByRole('button', { name: t.save }));
    expect(await screen.findByText(t.forbidden)).toBeInTheDocument();
    expect(nameInput()).toHaveValue('x');
  });
});

describe('SCR-09 版の競合（409）の項目比較（DES-125）', () => {
  /** 他の人が、メモ（利用者も変える）と予定工数（利用者は変えない）を変えた */
  const latest = () =>
    task({ version: 6, memo: '他の人のメモ', plannedHours: '6.00', hoursVariance: '-2.50' });

  function conflictSetup() {
    let first = true;
    const patches: unknown[] = [];
    const utils = setup('member', {
      [`PATCH /tasks/${TID}`]: (req) => {
        patches.push(req.body);
        if (first) {
          first = false;
          return problemResponse(409, 'VERSION_CONFLICT', conflictBody(latest()));
        }
        return task({ version: 7 });
      },
    });
    return { ...utils, patches };
  }

  async function causeConflict(u: ReturnType<typeof userEvent.setup>) {
    await ready();
    await replace(u, screen.getByLabelText(t.label.memo), '私のメモ');
    await replace(u, input(t.label.plannedEndDate), '2026-12-10');
    await u.click(screen.getByRole('button', { name: t.save }));
    return screen.findByRole('alertdialog', { name: c.title });
  }

  it('値が違う項目だけを比べる表を出し、採用の初期値は「変えていない＝最新／あなただけ＝あなた／両方＝最新（⚠）」', async () => {
    const { user: u } = conflictSetup();
    const dialog = await causeConflict(u);
    expect(dialog).toHaveTextContent(c.by('担当者B', '2026/11/14 10:32'));
    expect(dialog).toHaveTextContent(c.notApplied);
    const rows = within(dialog).getAllByRole('row').slice(1);
    // メモ（両方が変更）・予定終了日（あなただけ）・予定工数（他の人だけ）
    expect(rows).toHaveLength(3);
    const byLabel = (label: string) =>
      rows.find((r) => within(r).queryByText(label)) as HTMLElement;
    const memo = byLabel(t.label.memo);
    expect(memo).toHaveTextContent(c.both);
    expect(within(memo).getByRole('radio', { name: c.adoptLatest })).toBeChecked();
    const end = byLabel(t.label.plannedEndDate);
    expect(end).not.toHaveTextContent(c.both);
    expect(within(end).getByRole('radio', { name: c.adoptMine })).toBeChecked();
    const hours = byLabel(t.label.plannedHours);
    expect(hours).toHaveTextContent(c.unchanged);
    expect(within(hours).getByRole('radio', { name: c.adoptLatest })).toBeChecked();
    // 最初の焦点は［この内容で読み込む］
    expect(within(dialog).getByRole('button', { name: c.loadAdopted })).toHaveFocus();
  });

  it('［閉じる］：変えた項目は入力を残し、変えていない項目は最新にする。両方が変えた項目には注意。次の保存は変えた項目だけを最新の版番号で送る（RV2-001）', async () => {
    const { user: u, patches } = conflictSetup();
    const dialog = await causeConflict(u);
    await u.click(within(dialog).getByRole('button', { name: c.keep }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText(t.label.memo)).toHaveValue('私のメモ');
    expect(input(t.label.plannedEndDate)).toHaveValue('2026-12-10');
    // 変えていない項目は最新
    expect(input(t.label.plannedHours)).toHaveValue('6.00');
    // 両方が変えた項目（メモ）だけに注意を出す
    expect(screen.getByText(messages.common.othersChanged('他の人のメモ'))).toBeInTheDocument();
    expect(screen.getAllByText(/他の人も変更しました/)).toHaveLength(1);

    await u.click(screen.getByRole('button', { name: t.save }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({
      version: 6,
      memo: '私のメモ',
      plannedEndDate: '2026-12-10',
    });
  });

  it('競合のダイアログを開いている間の Ctrl＋Enter では保存しない（RV3-007）', async () => {
    const { user: u, patches } = conflictSetup();
    const dialog = await causeConflict(u);
    expect(patches).toHaveLength(1);
    await u.keyboard('{Control>}{Enter}{/Control}');
    await new Promise((r) => setTimeout(r, 100));
    expect(patches).toHaveLength(1);
    expect(dialog).toBeInTheDocument();
    // 閉じたあとは、フォームの中の Ctrl＋Enter で保存できる
    await u.click(within(dialog).getByRole('button', { name: c.keep }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await u.click(screen.getByLabelText(t.label.memo));
    await u.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(patches).toHaveLength(2));
  });

  it('最新を読み込んだあと、最終更新者・日時も最新の内容を出す（RV3-007）', async () => {
    const newer = () =>
      task({
        version: 6,
        memo: '他の人のメモ',
        lastUpdatedBy: { id: U1, displayName: '担当者C' },
        updatedAt: '2026-11-15T09:00:00+09:00',
      });
    const { user: u } = setup('member', {
      [`PATCH /tasks/${TID}`]: () =>
        problemResponse(409, 'VERSION_CONFLICT', conflictBody(newer())),
    });
    await ready();
    expect(screen.getByText(/担当者B/, { selector: 'bdi' })).toBeInTheDocument();
    await replace(u, screen.getByLabelText(t.label.memo), '私のメモ');
    await u.click(screen.getByRole('button', { name: t.save }));
    const dialog = await screen.findByRole('alertdialog', { name: c.title });
    await u.click(within(dialog).getByRole('button', { name: c.loadLatestOnly }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getAllByText(/担当者C/, { selector: 'bdi' }).length).toBeGreaterThan(0);
  });

  it('［閉じる］のあと、注意のある項目を直すと注意が消える', async () => {
    const { user: u } = conflictSetup();
    const dialog = await causeConflict(u);
    await u.click(within(dialog).getByRole('button', { name: c.keep }));
    await screen.findByText(messages.common.othersChanged('他の人のメモ'));
    await replace(u, screen.getByLabelText(t.label.memo), '他の人のメモ');
    expect(screen.queryByText(/他の人も変更しました/)).not.toBeInTheDocument();
  });

  it('［この内容で読み込む］：選んだ採用をフォームに入れ、版番号は最新にして、保存はしない', async () => {
    const { user: u, patches } = conflictSetup();
    const dialog = await causeConflict(u);
    // メモは「あなた」に切り替える
    const memoRow = within(dialog)
      .getAllByRole('row')
      .find((r) => within(r).queryByText(t.label.memo)) as HTMLElement;
    await u.click(within(memoRow).getByRole('radio', { name: c.adoptMine }));
    await u.click(within(dialog).getByRole('button', { name: c.loadAdopted }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(patches).toHaveLength(1);
    expect(screen.getByLabelText(t.label.memo)).toHaveValue('私のメモ');
    expect(input(t.label.plannedHours)).toHaveValue('6.00');
    expect(input(t.label.plannedEndDate)).toHaveValue('2026-12-10');
    // 確認して［保存］すると、最新を基準に違う項目だけを最新の版番号で送る
    await u.click(screen.getByRole('button', { name: t.save }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ version: 6, memo: '私のメモ', plannedEndDate: '2026-12-10' });
  });

  it('［最新の内容だけ読み込む（入力を破棄）］：入力を破棄して最新にする', async () => {
    const { user: u, patches } = conflictSetup();
    const dialog = await causeConflict(u);
    await u.click(within(dialog).getByRole('button', { name: c.loadLatestOnly }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText(t.label.memo)).toHaveValue('他の人のメモ');
    expect(input(t.label.plannedEndDate)).toHaveValue('2026-12-05');
    // 変えていないので、保存しても要求は増えない
    await u.click(screen.getByRole('button', { name: t.save }));
    expect(patches).toHaveLength(1);
  });

  it('409 の本文に現在の内容がなければ、GET /tasks/{id} で取り直して比べる', async () => {
    let first = true;
    let reads = 0;
    const { user: u } = setup('member', {
      [`GET /tasks/${TID}`]: () => {
        reads += 1;
        return reads === 1 ? task() : latest();
      },
      [`PATCH /tasks/${TID}`]: () => {
        first = false;
        return problemResponse(409, 'VERSION_CONFLICT', conflictBody(null));
      },
    });
    await ready();
    await replace(u, screen.getByLabelText(t.label.memo), '私のメモ');
    await u.click(screen.getByRole('button', { name: t.save }));
    const dialog = await screen.findByRole('alertdialog', { name: c.title });
    expect(first).toBe(false);
    expect(within(dialog).getAllByRole('row').length).toBeGreaterThan(1);
  });

  it('削除されていた（409 の conflict.deleted）：保存を無効にして閉じるだけにする', async () => {
    const { user: u } = setup('member', {
      [`PATCH /tasks/${TID}`]: () =>
        problemResponse(409, 'VERSION_CONFLICT', conflictBody(null, true)),
    });
    await ready();
    await replace(u, nameInput(), 'x');
    await u.click(screen.getByRole('button', { name: t.save }));
    expect(await screen.findByText(t.deletedBand)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.save })).not.toBeInTheDocument();
  });
});
