import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { ActiveNotice } from '../shared';
import {
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

const m = messages.common.notice;

function item(id: string, body: string, over: Partial<ActiveNotice> = {}): ActiveNotice {
  return {
    id,
    body,
    displayFrom: '2026-11-10T00:00:00+09:00',
    displayUntil: '2099-11-30T00:00:00+09:00',
    maintenanceStart: null,
    maintenanceEnd: null,
    ...over,
  };
}

function setup(
  path: string,
  items: ActiveNotice[] | ApiHandler,
  extra: Record<string, ApiHandler> = {},
) {
  const api = stubApi({
    'GET /notices/active': typeof items === 'function' ? items : () => ({ items }),
    ...extra,
  });
  return { api, ...renderApp(path), user: userEvent.setup() };
}

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

describe('お知らせの帯（設計 5.2。SCR-01 を含む全画面の最上部）', () => {
  it('表示期間の終了を過ぎたお知らせは、取り直しを待たずに消える（/sync は時刻の切り替わりを伝えない。B-83）', async () => {
    const until = new Date(Date.now() + 2500).toISOString();
    setup('/login', [
      item('n1', 'すぐ終わる', { displayUntil: until }),
      item('n2', 'まだ続く'),
      item('n3', 'もう終わっている', { displayUntil: '2020-01-01T00:00:00+09:00' }),
    ]);
    expect(await screen.findByText('すぐ終わる')).toBeInTheDocument();
    expect(screen.queryByText('もう終わっている')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('すぐ終わる')).not.toBeInTheDocument(), {
      // 実時間で2.5秒後に消えるのを待つ（既定の4秒に余裕を足した値）
      timeout: 6000,
    });
    expect(screen.getByText('まだ続く')).toBeInTheDocument();
  });

  it('ログイン画面（未認証）に出る。region「お知らせ」・見出し語・role="alert" は使わない・閉じるボタンなし', async () => {
    setup('/login', [item('n1', '11/20 夜に更新します')]);
    const region = await screen.findByRole('region', { name: m.region });
    expect(region).toHaveTextContent(m.label);
    expect(region).toHaveTextContent('11/20 夜に更新します');
    expect(within(region).queryByRole('alert')).not.toBeInTheDocument();
    expect(region).not.toHaveAttribute('role', 'alert');
    expect(within(region).queryByRole('button')).not.toBeInTheDocument();
    // ログイン画面の入力欄も使える（帯はフォームを邪魔しない）
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.auth.login.title }),
    ).toBeInTheDocument();
  });

  it('利用者が入力した文は <bdi> で囲む（右から左への制御文字の影響を隔離。SEC-069）', async () => {
    setup('/login', [item('n1', '連絡先 ‮moc.elpmaxe')]);
    const region = await screen.findByRole('region', { name: m.region });
    expect(region.querySelector('.notice-text > bdi')).toHaveTextContent('連絡先');
  });

  it('停止予定があれば、本文の先頭に「11/20（金）22:00〜11/21（土）6:00 に停止します。」を自動で付ける', async () => {
    setup('/login', [
      item('n1', 'ご協力をお願いします', {
        maintenanceStart: '2026-11-20T22:00:00+09:00',
        maintenanceEnd: '2026-11-21T06:00:00+09:00',
      }),
    ]);
    expect(await screen.findByRole('region', { name: m.region })).toHaveTextContent(
      '11/20（金）22:00〜11/21（土）6:00 に停止します。ご協力をお願いします',
    );
  });

  it('新しい順に最大2件。超える分は「ほか N 件」で開き、閉じられる', async () => {
    const { user: u } = setup('/login', [
      item('a', '古い', { displayFrom: '2026-11-01T00:00:00+09:00' }),
      item('b', '最新', { displayFrom: '2026-11-12T00:00:00+09:00' }),
      item('c', '中間', { displayFrom: '2026-11-08T00:00:00+09:00' }),
    ]);
    const region = await screen.findByRole('region', { name: m.region });
    expect(region).toHaveTextContent('最新');
    expect(region).toHaveTextContent('中間');
    expect(region).not.toHaveTextContent('古い');
    expect(region.textContent?.indexOf('最新')).toBeLessThan(
      region.textContent?.indexOf('中間') ?? 0,
    );

    await u.click(within(region).getByRole('button', { name: m.more(1) }));
    expect(region).toHaveTextContent('古い');
    expect(within(region).getByRole('button', { name: m.hideMore })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await u.click(within(region).getByRole('button', { name: m.hideMore }));
    expect(region).not.toHaveTextContent('古い');
  });

  it('お知らせがなければ出さない。取得に失敗しても画面を邪魔せず、何も出さない', async () => {
    setup('/login', []);
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.auth.login.title }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: m.region })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
    setup('/login', () => problemResponse(500, 'INTERNAL_ERROR'));
    expect(
      await screen.findAllByRole('heading', { level: 1, name: messages.auth.login.title }),
    ).not.toHaveLength(0);
    expect(screen.queryByRole('region', { name: m.region })).not.toBeInTheDocument();
  });

  it('保守中（503）でも帯の取得は応答する前提。応答があれば SCR-E の上にも出る', async () => {
    setup('/', [item('n1', '保守のお知らせ')], {
      'GET /auth/session': () => problemResponse(503, 'MAINTENANCE'),
    });
    expect(await screen.findByRole('region', { name: m.region })).toHaveTextContent(
      '保守のお知らせ',
    );
  });

  it('ログイン後の枠（AppShell）にも出る。本文は文字として描画する（HTML を解釈しない）', async () => {
    setup('/tasks', [item('n1', '<img src=x onerror=alert(1)><b>強調</b>')], {
      'GET /auth/session': () => makeSession('member'),
    });
    const region = await screen.findByRole('region', { name: m.region });
    expect(region).toHaveTextContent('<img src=x onerror=alert(1)><b>強調</b>');
    expect(region.querySelector('img')).toBeNull();
    expect(region.querySelector('b')).toBeNull();
    expect(await screen.findByRole('navigation', { name: messages.nav.label })).toBeInTheDocument();
  });

  it('スマートフォン：1行に省略し、［全文を表示］で開く（aria-expanded）', async () => {
    setPhone(true);
    const { user: u } = setup('/login', [item('n1', '長いお知らせの本文')]);
    const region = await screen.findByRole('region', { name: m.region });
    const line = region.querySelector('.notice-line');
    expect(line).toHaveClass('notice-line-collapsed');
    const toggle = within(region).getByRole('button', { name: m.expand });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await u.click(toggle);
    expect(region.querySelector('.notice-line')).not.toHaveClass('notice-line-collapsed');
    expect(within(region).getByRole('button', { name: m.collapse })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });
});
