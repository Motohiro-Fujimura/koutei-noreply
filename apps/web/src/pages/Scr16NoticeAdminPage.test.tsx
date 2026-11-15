import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMaintenanceRange } from '../lib/noticeTime';
import { messages } from '../messages';
import type { Notice, Role } from '../shared';
import {
  enter,
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

const m = messages.notices;
const d = m.dialog;

const DAY = 86_400_000;

/** 日本時間の壁時計（datetime-local の値）。now から days 日後の hh:mm */
function jstLocal(days: number, hhmm: string): string {
  const shifted = new Date(Date.now() + 9 * 3_600_000 + days * DAY);
  return `${shifted.toISOString().slice(0, 10)}T${hhmm}`;
}

// 停止予定は、いつ実行しても3日以上先の夜間（警告が出ない）になるよう、現在からの相対で作る
const MS = `${jstLocal(10, '22:00')}:00+09:00`;
const ME = `${jstLocal(11, '02:00')}:00+09:00`;

function notice(over: Partial<Notice> = {}): Notice {
  return {
    id: 'n1',
    body: '11/20 夜にシステムを更新します。作業中は利用できません。',
    displayFrom: new Date(Date.now() - 2 * DAY).toISOString(),
    displayUntil: new Date(Date.now() + 5 * DAY).toISOString(),
    maintenanceStart: MS,
    maintenanceEnd: ME,
    createdBy: { id: 'u1', displayName: '山田（営業）' },
    version: 2,
    updatedAt: '2026-11-14T09:00:00+09:00',
    ...over,
  };
}

const ITEMS = [
  notice(),
  notice({
    id: 'n2',
    body: '来月の予定です',
    displayFrom: new Date(Date.now() + 10 * DAY).toISOString(),
    displayUntil: new Date(Date.now() + 20 * DAY).toISOString(),
    maintenanceStart: null,
    maintenanceEnd: null,
  }),
  notice({
    id: 'n3',
    body: '終わったお知らせ',
    displayFrom: new Date(Date.now() - 20 * DAY).toISOString(),
    displayUntil: new Date(Date.now() - 10 * DAY).toISOString(),
    maintenanceStart: null,
    maintenanceEnd: null,
  }),
];

function setup(role: Role = 'admin', routes: Record<string, ApiHandler> = {}) {
  const api = stubApi({
    'GET /auth/session': () => makeSession(role),
    'GET /notices': () => ({ items: ITEMS, total: ITEMS.length, limit: 50, offset: 0 }),
    ...routes,
  });
  const utils = renderApp('/admin/notices');
  return { api, ...utils, user: userEvent.setup() };
}

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

function field(dialog: HTMLElement, label: string) {
  return within(dialog).getByLabelText(new RegExp(label));
}

function setLocal(dialog: HTMLElement, label: string, value: string) {
  fireEvent.change(field(dialog, label), { target: { value } });
}

async function openCreate(u: ReturnType<typeof userEvent.setup>) {
  await u.click((await screen.findAllByRole('button', { name: m.create }))[0] as HTMLElement);
  return screen.findByRole('dialog', { name: d.createTitle });
}

async function fillValid(
  u: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  maintenance: { start: string; end: string } | null,
) {
  await enter(u, field(dialog, d.body), '夜間に保守を行います');
  setLocal(dialog, d.displayFrom, jstLocal(0, '09:00'));
  setLocal(dialog, d.displayUntil, jstLocal(12, '09:00'));
  if (maintenance) {
    setLocal(dialog, d.maintenanceStart, maintenance.start);
    setLocal(dialog, d.maintenanceEnd, maintenance.end);
  }
}

describe('SCR-16 お知らせ管理：一覧', () => {
  it('列・表示期間・停止予定・状態（予約・表示中・終了）を出す', async () => {
    setup();
    expect(await screen.findByRole('heading', { level: 1, name: m.title })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: m.tableLabel });
    for (const col of Object.values(m.col)) {
      expect(within(table).getByRole('columnheader', { name: col })).toBeInTheDocument();
    }
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent(formatMaintenanceRange(MS, ME));
    expect(rows[0]).toHaveTextContent(m.status.active);
    expect(rows[1]).toHaveTextContent(m.status.scheduled);
    expect(rows[1]).toHaveTextContent(m.none);
    expect(rows[2]).toHaveTextContent(m.status.ended);
    expect(screen.getByText(m.count(3, 3))).toBeInTheDocument();
    // 表示中だけ［表示を終了］を出す
    expect(screen.getAllByRole('button', { name: new RegExp(`${m.end}$`) })).toHaveLength(1);
  });

  it('空：「お知らせはありません。」と［＋お知らせを登録］', async () => {
    setup('admin', { 'GET /notices': () => ({ items: [], total: 0, limit: 50, offset: 0 }) });
    expect(await screen.findByText(m.empty)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: m.create }).length).toBeGreaterThan(0);
  });

  it('読み込み中は骨組み。取得の失敗はエラーのカード', async () => {
    setup('admin', {
      'GET /notices': () => new Promise<Response>(() => undefined),
    });
    expect(await screen.findByRole('status', { name: m.loading })).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('取得の失敗：要求 ID つきのカード', async () => {
    setup('admin', {
      'GET /notices': () => problemResponse(500, 'INTERNAL_ERROR', { requestId: 'rq-16' }),
    });
    expect(await screen.findByText(m.loadFailed)).toBeInTheDocument();
    expect(screen.getByText('rq-16')).toBeInTheDocument();
  });

  it('総数が多いとき：［さらに読み込む］で limit を増やす', async () => {
    const { api, user: u } = setup('admin', {
      'GET /notices': () => ({ items: ITEMS, total: 120, limit: 50, offset: 0 }),
    });
    await screen.findByRole('table');
    await u.click(screen.getByRole('button', { name: m.more }));
    await waitFor(() =>
      expect(api.fetchMock.mock.calls.some(([url]) => String(url).includes('limit=100'))).toBe(
        true,
      ),
    );
  });

  it('担当者は SCR-E「権限なし」。スマートフォンは「PC で操作してください」', async () => {
    setup('member');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.forbidden.title }),
    ).toBeInTheDocument();
    vi.unstubAllGlobals();
    setPhone(true);
    setup('admin');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.pcOnly.title }),
    ).toBeInTheDocument();
  });
});

describe('SCR-16 お知らせ管理：登録', () => {
  it('入力チェック：必須・終了が開始より前・停止予定は両方か両方なし・終了が開始より前', async () => {
    const { api, user: u } = setup();
    const dialog = await openCreate(u);
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    for (const text of [m.error.bodyRequired, m.error.fromRequired, m.error.untilRequired]) {
      expect((await within(dialog).findAllByText(new RegExp(text))).length).toBeGreaterThan(0);
    }
    expect(within(dialog).getByRole('alert')).toHaveTextContent(messages.auth.form.summary(3));

    await enter(u, field(dialog, d.body), '本文');
    setLocal(dialog, d.displayFrom, jstLocal(2, '09:00'));
    setLocal(dialog, d.displayUntil, jstLocal(1, '09:00'));
    setLocal(dialog, d.maintenanceStart, jstLocal(8, '22:00'));
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    for (const text of [m.error.untilOrder, m.error.maintenanceBoth]) {
      expect((await within(dialog).findAllByText(new RegExp(text))).length).toBeGreaterThan(0);
    }
    setLocal(dialog, d.maintenanceEnd, jstLocal(8, '21:00'));
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    expect(
      (await within(dialog).findAllByText(new RegExp(m.error.maintenanceOrder))).length,
    ).toBeGreaterThan(0);
    expect(api.calls('POST', '/notices')).toHaveLength(0);
  });

  it('本文の文字数：残り文字数を出し、1,000文字を超えたら誤り', async () => {
    const { user: u } = setup();
    const dialog = await openCreate(u);
    await enter(u, field(dialog, d.body), 'あ'.repeat(1001));
    expect(within(dialog).getByText(messages.common.charsOver(1))).toBeInTheDocument();
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    expect(
      (await within(dialog).findAllByText(new RegExp(m.error.bodyLong))).length,
    ).toBeGreaterThan(0);
  });

  it('プレビュー：停止予定を本文の先頭に自動で付け、実際の帯と同じ見た目（region）', async () => {
    const { user: u } = setup();
    const dialog = await openCreate(u);
    expect(within(dialog).getByText(d.previewEmpty)).toBeInTheDocument();
    await enter(u, field(dialog, d.body), 'ご不便をおかけします');
    setLocal(dialog, d.maintenanceStart, '2026-11-20T22:00');
    setLocal(dialog, d.maintenanceEnd, '2026-11-21T06:00');
    const preview = within(dialog).getByRole('region', { name: d.preview });
    expect(preview).toHaveTextContent(
      '11/20（金）22:00〜11/21（土）6:00 に停止します。ご不便をおかけします',
    );
    expect(preview).toHaveTextContent(messages.common.notice.label);
  });

  it('警告なし（3日以上先・22:00〜翌6:00）：確認なしで POST。日時は +09:00 つきで送る', async () => {
    const { api, user: u } = setup('admin', {
      'POST /notices': () => ({ notice: notice(), warnings: [] }),
    });
    const dialog = await openCreate(u);
    const start = jstLocal(6, '22:00');
    const end = jstLocal(7, '05:00');
    await fillValid(u, dialog, { start, end });
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    expect(await screen.findByText(m.created)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    const body = api.calls('POST', '/notices')[0]?.body as Record<string, string>;
    expect(body['body']).toBe('夜間に保守を行います');
    expect(body['maintenanceStart']).toBe(`${start}:00+09:00`);
    expect(body['maintenanceEnd']).toBe(`${end}:00+09:00`);
    expect(body['displayFrom']).toMatch(/T09:00:00\+09:00$/);
  });

  it('警告①：停止予定の開始が3日未満 → 確認。［戻る］で入力を残し、［このまま登録する］で送る', async () => {
    const { api, user: u } = setup('admin', {
      'POST /notices': () => ({
        notice: notice(),
        warnings: [{ code: 'MAINTENANCE_SHORT_NOTICE', message: '3日未満' }],
      }),
    });
    const dialog = await openCreate(u);
    await fillValid(u, dialog, { start: jstLocal(1, '22:00'), end: jstLocal(2, '05:00') });
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    const warn = await screen.findByRole('alertdialog', { name: m.warn.title });
    expect(warn).toHaveTextContent(m.warn.short);
    expect(warn).not.toHaveTextContent(m.warn.outside);
    expect(api.calls('POST', '/notices')).toHaveLength(0);
    await u.click(within(warn).getByRole('button', { name: m.warn.back }));
    expect(field(dialog, d.body)).toHaveValue('夜間に保守を行います');

    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    const again = await screen.findByRole('alertdialog', { name: m.warn.title });
    await u.click(within(again).getByRole('button', { name: m.warn.run }));
    expect(await screen.findByText(m.created)).toBeInTheDocument();
    expect(api.calls('POST', '/notices')).toHaveLength(1);
  });

  it('警告②：保守時間帯（22:00〜翌6:00）の外 → 確認。両方の警告があれば両方出す', async () => {
    const { user: u } = setup();
    const dialog = await openCreate(u);
    await fillValid(u, dialog, { start: jstLocal(6, '13:00'), end: jstLocal(6, '15:00') });
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    const warn = await screen.findByRole('alertdialog', { name: m.warn.title });
    expect(warn).toHaveTextContent(m.warn.outside);
    expect(warn).not.toHaveTextContent(m.warn.short);
    await u.click(within(warn).getByRole('button', { name: m.warn.back }));

    setLocal(dialog, d.maintenanceStart, jstLocal(1, '13:00'));
    setLocal(dialog, d.maintenanceEnd, jstLocal(1, '15:00'));
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    const both = await screen.findByRole('alertdialog', { name: m.warn.title });
    expect(both).toHaveTextContent(m.warn.short);
    expect(both).toHaveTextContent(m.warn.outside);
  });

  it('サーバーが想定外の警告を返したときは、保存した旨と警告を知らせる', async () => {
    const { user: u } = setup('admin', {
      'POST /notices': () => ({
        notice: notice(),
        warnings: [{ code: 'MAINTENANCE_OUTSIDE_WINDOW', message: '時間帯の外です' }],
      }),
    });
    const dialog = await openCreate(u);
    await fillValid(u, dialog, null);
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    expect(await screen.findByText(m.warn.serverWarn('時間帯の外です'))).toBeInTheDocument();
  });

  it('サーバーの入力エラー（400）：該当の項目に出す', async () => {
    const { user: u } = setup('admin', {
      'POST /notices': () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'body', code: 'REQUIRED', message: 'サーバーの本文の指摘' }],
        }),
    });
    const dialog = await openCreate(u);
    await fillValid(u, dialog, null);
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    expect((await within(dialog).findAllByText(/サーバーの本文の指摘/)).length).toBeGreaterThan(0);
    expect(field(dialog, d.body)).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('SCR-16 お知らせ管理：編集・終了・入力の破棄', () => {
  it('編集：既存の値（日本時間）が入り、変更した内容を版番号つきで PATCH', async () => {
    const { api, user: u } = setup('admin', {
      'PATCH /notices/n1': () => ({ notice: notice({ version: 3 }), warnings: [] }),
    });
    await u.click(
      await screen.findByRole('button', {
        name: m.editLabel('11/20 夜にシステムを更新します。作業中は利用できません。'),
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: d.editTitle });
    expect(field(dialog, d.maintenanceStart)).toHaveValue(jstLocal(10, '22:00'));
    expect(field(dialog, d.maintenanceEnd)).toHaveValue(jstLocal(11, '02:00'));
    await u.click(within(dialog).getByRole('button', { name: d.submitEdit }));
    expect(
      await within(dialog).findByText(messages.projects.detail.form.noChange),
    ).toBeInTheDocument();

    await u.clear(field(dialog, d.body));
    await enter(u, field(dialog, d.body), '変更後の本文');
    await u.click(within(dialog).getByRole('button', { name: d.submitEdit }));
    expect(await screen.findByText(m.saved)).toBeInTheDocument();
    // 変えた項目（本文）だけを送る。表示期間・停止予定は送らない（秒を含む期間を黙って変えない）
    expect(api.calls('PATCH', '/notices/n1')[0]?.body).toEqual({
      version: 2,
      body: '変更後の本文',
    });
  });

  it('競合（409）：ダイアログ。［最新を読み込む］で閉じて取り直す', async () => {
    const { api, user: u } = setup('admin', {
      'PATCH /notices/n2': () =>
        problemResponse(409, 'VERSION_CONFLICT', {
          conflict: {
            resource: 'notice',
            id: 'n2',
            deleted: false,
            currentVersion: 5,
            lastUpdatedBy: { id: 'u2', displayName: '管理者B' },
            lastUpdatedAt: '2026-11-14T10:32:00+09:00',
            current: null,
          },
        }),
    });
    await u.click(await screen.findByRole('button', { name: m.editLabel('来月の予定です') }));
    const dialog = await screen.findByRole('dialog', { name: d.editTitle });
    await u.clear(field(dialog, d.body));
    await enter(u, field(dialog, d.body), '別の本文');
    await u.click(within(dialog).getByRole('button', { name: d.submitEdit }));
    const conflict = await screen.findByRole('alertdialog', {
      name: messages.common.conflict.title,
    });
    expect(conflict).toHaveTextContent(
      '管理者B さんが 2026/11/14 10:32 にこのお知らせを更新しました。',
    );
    const before = api.calls('GET', '/notices').length;
    await u.click(within(conflict).getByRole('button', { name: messages.common.conflict.reload }));
    await waitFor(() => expect(api.calls('GET', '/notices').length).toBeGreaterThan(before));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: d.editTitle })).not.toBeInTheDocument(),
    );
  });

  it('［表示を終了］：確認（最初の焦点は［やめる］）→ サーバーの時刻で終える { endNow: true, version }（端末の時計を送らない）', async () => {
    const { api, user: u } = setup('admin', {
      'PATCH /notices/n1': () => ({ notice: notice(), warnings: [] }),
    });
    await u.click(
      await screen.findByRole('button', {
        name: m.endLabel('11/20 夜にシステムを更新します。作業中は利用できません。'),
      }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: m.endTitle });
    expect(within(dialog).getByRole('button', { name: messages.auth.form.cancel })).toHaveFocus();
    await u.click(within(dialog).getByRole('button', { name: m.endRun }));
    expect(await screen.findByText(m.ended)).toBeInTheDocument();
    expect(api.calls('PATCH', '/notices/n1')[0]?.body).toEqual({ version: 2, endNow: true });
  });

  it('予約の行にだけ［予約を取り消す］：確認のあと { endNow: true, version } で PATCH。表示中の行には出さない', async () => {
    const { api, user: u } = setup('admin', {
      'PATCH /notices/n2': () => ({ notice: notice({ id: 'n2' }), warnings: [] }),
    });
    expect(
      await screen.findByRole('button', {
        name: m.endLabel('11/20 夜にシステムを更新します。作業中は利用できません。'),
      }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /の予約を取り消す$/ })).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: m.cancelLabel('来月の予定です') }));
    const dialog = await screen.findByRole('alertdialog', { name: m.cancelTitle });
    expect(dialog).toHaveTextContent(m.cancelBody);
    expect(within(dialog).getByRole('button', { name: messages.auth.form.cancel })).toHaveFocus();
    await u.click(within(dialog).getByRole('button', { name: m.cancelRun }));
    expect(await screen.findByText(m.cancelled)).toBeInTheDocument();
    expect(api.calls('PATCH', '/notices/n2')[0]?.body).toEqual({ version: 2, endNow: true });
  });

  it('終了済みでサーバーが何も変えずに 200 を返しても、一覧を取り直すだけ', async () => {
    const { api, user: u } = setup('admin', {
      'PATCH /notices/n1': () => ({ notice: notice(), warnings: [] }),
    });
    await u.click(
      await screen.findByRole('button', {
        name: m.endLabel('11/20 夜にシステムを更新します。作業中は利用できません。'),
      }),
    );
    const before = api.calls('GET', '/notices').length;
    await u.click(
      within(await screen.findByRole('alertdialog', { name: m.endTitle })).getByRole('button', {
        name: m.endRun,
      }),
    );
    await screen.findByText(m.ended);
    await waitFor(() => expect(api.calls('GET', '/notices').length).toBeGreaterThan(before));
  });

  it('終了・取り消しの 400 DATETIME_ORDER は、編集で期間を直すよう案内する', async () => {
    const { user: u } = setup('admin', {
      'PATCH /notices/n2': () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'displayUntil', code: 'DATETIME_ORDER', message: 'x' }],
        }),
    });
    await u.click(await screen.findByRole('button', { name: m.cancelLabel('来月の予定です') }));
    await u.click(
      within(await screen.findByRole('alertdialog', { name: m.cancelTitle })).getByRole('button', {
        name: m.cancelRun,
      }),
    );
    expect(await screen.findByText(m.error.datetimeOrder)).toBeInTheDocument();
  });

  it('入力欄に「ログイン前の画面にも表示され、社外からも読めます…」の注意を出す', async () => {
    const { user: u } = setup();
    const dialog = await openCreate(u);
    expect(within(dialog).getByText(d.publicNotice)).toBeInTheDocument();
    expect(d.publicNotice).toBe(
      'ログイン前の画面にも表示され、社外からも読めます。個人情報・社内の機密は書かないでください',
    );
  });

  it('見えない文字（400 INVALID_FORMAT）は「表示されない文字（制御文字）が含まれています」。期間の順序（DATETIME_ORDER）は専用の文言', async () => {
    const { user: u } = setup('admin', {
      'POST /notices': () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [
            { field: 'body', code: 'INVALID_FORMAT', message: 'x' },
            { field: 'displayUntil', code: 'DATETIME_ORDER', message: 'y' },
          ],
        }),
    });
    const dialog = await openCreate(u);
    await fillValid(u, dialog, null);
    await u.click(within(dialog).getByRole('button', { name: d.submitCreate }));
    expect(
      (await within(dialog).findAllByText(new RegExp(messages.common.invalidChars))).length,
    ).toBeGreaterThan(0);
    expect(
      (await within(dialog).findAllByText(new RegExp(m.error.datetimeOrder))).length,
    ).toBeGreaterThan(0);
  });

  it('一覧の本文と帯・プレビューの文は <bdi> で囲む（双方向の制御文字の影響を隔離）', async () => {
    setup();
    const table = await screen.findByRole('table', { name: m.tableLabel });
    expect(table.querySelector('th bdi')).not.toBeNull();
  });

  it('競合で［閉じる］：他の人が変えた項目は最新に、自分が変えた項目は残す。両方が変えた項目に注意を出し、保存は変えた項目だけ最新の版番号で送る（RV2-001）', async () => {
    let first = true;
    let items = ITEMS;
    const latestUntil = new Date(Date.now() + 25 * DAY).toISOString();
    const { api, user: u } = setup('admin', {
      'GET /notices': () => ({ items, total: items.length, limit: 50, offset: 0 }),
      'PATCH /notices/n2': () => {
        if (first) {
          first = false;
          // 他の管理者が、本文と表示終了日時を変えた（版 2→5）
          items = ITEMS.map((n) =>
            n.id === 'n2'
              ? { ...n, body: '他の人の本文', displayUntil: latestUntil, version: 5 }
              : n,
          );
          return problemResponse(409, 'VERSION_CONFLICT', {
            conflict: {
              resource: 'notice',
              id: 'n2',
              deleted: false,
              currentVersion: 5,
              lastUpdatedBy: { id: 'u2', displayName: '管理者B' },
              lastUpdatedAt: '2026-11-14T10:32:00+09:00',
              current: null,
            },
          });
        }
        return { notice: notice({ id: 'n2', version: 6 }), warnings: [] };
      },
    });
    await u.click(await screen.findByRole('button', { name: m.editLabel('来月の予定です') }));
    const dialog = await screen.findByRole('dialog', { name: d.editTitle });
    await u.clear(field(dialog, d.body));
    await enter(u, field(dialog, d.body), '自分の本文');
    await u.click(within(dialog).getByRole('button', { name: d.submitEdit }));
    const conflict = await screen.findByRole('alertdialog', {
      name: messages.common.conflict.title,
    });
    await u.click(within(conflict).getByRole('button', { name: messages.common.conflict.keep }));
    // 変えていない表示終了日時は最新に置き換わる
    await waitFor(() =>
      expect(field(dialog, d.displayUntil)).toHaveValue(
        new Date(new Date(latestUntil).getTime() + 9 * 3_600_000).toISOString().slice(0, 16),
      ),
    );
    // 自分の本文は残り、他の人も本文を変えたので注意を出す
    expect(field(dialog, d.body)).toHaveValue('自分の本文');
    expect(
      within(dialog).getByText(/他の人も変更しました（最新：他の人の本文）/),
    ).toBeInTheDocument();
    await u.click(within(dialog).getByRole('button', { name: d.submitEdit }));
    await waitFor(() => expect(api.calls('PATCH', '/notices/n2')).toHaveLength(2));
    // 他の人が変えた表示終了日時を古い値で送り直さない
    expect(api.calls('PATCH', '/notices/n2')[1]?.body).toEqual({ version: 5, body: '自分の本文' });
  });

  it('入力があるとき：［キャンセル］・Esc で破棄の確認。入力がなければそのまま閉じる', async () => {
    const { user: u } = setup();
    let dialog = await openCreate(u);
    await u.click(within(dialog).getByRole('button', { name: messages.common.cancel }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: d.createTitle })).not.toBeInTheDocument(),
    );

    dialog = await openCreate(u);
    await enter(u, field(dialog, d.body), '途中');
    await u.click(within(dialog).getByRole('button', { name: messages.common.cancel }));
    let discard = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    await u.click(within(discard).getByRole('button', { name: messages.common.discard.back }));
    expect(field(dialog, d.body)).toHaveValue('途中');

    await u.keyboard('{Escape}');
    discard = await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    await u.click(within(discard).getByRole('button', { name: messages.common.discard.run }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: d.createTitle })).not.toBeInTheDocument(),
    );
  });
});
