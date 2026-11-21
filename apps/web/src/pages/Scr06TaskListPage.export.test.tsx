import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { Role } from '../shared';
import {
  baseRoutes,
  listBody,
  listItem,
  PID,
  S1,
  S2,
  task,
  TID,
  U1,
  U2,
} from '../test/taskFixtures';
import { problemResponse, renderApp, setPhone, stubApi, type ApiHandler } from '../test/helpers';

/** SCR-06 の［CSV 出力］と注記（設計 7.6.6・DES-017、API #58）。W3-6 で隠していたものをインクリメント5で出す。 */
const m = messages.csvImport.export;

const ROWS = () => [
  listItem({ id: TID, no: 1, name: '設計レビューの実施' }),
  listItem({ id: 'b2c3d4e5-0000-4000-8000-000000000002', no: 2, name: '別のタスク' }),
];

const csv = (name = 'tasks-20261114-1530.csv') =>
  new Response('﻿"No.","案件区分"\r\n"1","新規開発"\r\n', {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    },
  });

const saved: { href: string; download: string }[] = [];

function setup(
  role: Role,
  routes: Record<string, ApiHandler> = {},
  path = '/tasks',
  rows = ROWS(),
) {
  const api = stubApi({
    ...baseRoutes(role),
    'GET /tasks': () => listBody(rows),
    [`GET /tasks/${TID}`]: () => task(),
    'GET /tasks/export': () => csv(),
    ...routes,
  });
  const utils = renderApp(path);
  return { api, ...utils, user: userEvent.setup() };
}

const exportButton = (n: number) =>
  screen.findByRole('button', { name: new RegExp(`^${m.button(n)}`) });

beforeEach(() => {
  setPhone(false);
  saved.length = 0;
  URL.createObjectURL = vi.fn(() => 'blob:csv-test');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ href: this.href, download: this.download });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SCR-06 CSV 出力（DES-017）', () => {
  it('件数を名札に含め、近くに注記を出す。押すと #58 を呼び、サーバーが示した名前で保存する', async () => {
    const { api, user: u } = setup('member');
    const button = await exportButton(2);
    expect(button).toBeEnabled();
    expect(screen.getByText(m.note)).toBeInTheDocument();
    expect(button).toHaveAccessibleDescription(m.note);

    await u.click(button);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.download).toBe('tasks-20261114-1530.csv');
    expect(saved[0]?.href).toBe('blob:csv-test');
    expect(await screen.findByText(m.done('tasks-20261114-1530.csv'))).toBeInTheDocument();
    const calls = api.calls('GET', '/tasks/export');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get('Accept')).toContain('text/csv');
  });

  it('今の絞り込み・並べ替えをそのまま渡す（担当者の複数と「未設定」＝none。limit・offset は渡さない）', async () => {
    const { api, user: u } = setup(
      'admin',
      {},
      `/tasks?project=${PID}&me=1&archived=1&status=${S1},${S2}&due=soon&plan=${U1},none&actual=${U2}&sort=plannedEndDate:desc&cols=name`,
    );
    await u.click(await exportButton(2));
    await waitFor(() => expect(api.calls('GET', '/tasks/export')).toHaveLength(1));
    const q = api.calls('GET', '/tasks/export')[0]?.query;
    expect(q?.getAll('projectId')).toEqual([PID]);
    expect(q?.get('mine')).toBe('true');
    expect(q?.get('includeArchived')).toBe('true');
    expect(q?.getAll('statusId')).toEqual([S1, S2]);
    expect(q?.get('due')).toBe('soon');
    expect(q?.getAll('plannedAssigneeId')).toEqual([U1, 'none']);
    expect(q?.getAll('actualAssigneeId')).toEqual([U2]);
    expect(q?.get('sort')).toBe('plannedEndDate:desc');
    // 未知のクエリは 400 になる（API 4.9）。画面の列の指定・続きの取得の値は渡さない
    expect([...(q?.keys() ?? [])].sort()).toEqual(
      [
        'actualAssigneeId',
        'due',
        'includeArchived',
        'mine',
        'plannedAssigneeId',
        'plannedAssigneeId',
        'projectId',
        'sort',
        'statusId',
        'statusId',
      ].sort(),
    );
  });

  it('作成中は「CSV を作成しています…」を出してボタンを無効にし、終わったら戻る', async () => {
    let finish: (r: Response) => void = () => undefined;
    const { user: u } = setup('member', {
      'GET /tasks/export': () => new Promise<Response>((resolve) => (finish = resolve)),
    });
    await u.click(await exportButton(2));
    expect(await screen.findByText(m.making)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: new RegExp(`^${m.button(2)}`) })).toBeDisabled();
    finish(csv());
    await waitFor(() => expect(screen.queryByText(m.making)).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: new RegExp(`^${m.button(2)}`) })).toBeEnabled();
  });

  it('一覧が読み込み中・失敗のときは 0 件と言わない：名札は「CSV 出力」で、無効の理由の文を出さない（RV5-010）', async () => {
    setup('member', { 'GET /tasks': () => problemResponse(500, 'INTERNAL_ERROR') });
    const button = await screen.findByRole('button', { name: new RegExp(`^${m.buttonUnknown}`) });
    expect(button).toHaveTextContent(/^CSV 出力$/);
    expect(screen.queryByText(m.empty)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: new RegExp(`^${m.button(0)}`) })).toBeNull();
  });

  it('0件のときは無効にし「出力するタスクがありません」を添える', async () => {
    const { api } = setup('member', {}, '/tasks', []);
    const button = await exportButton(0);
    expect(button).toBeDisabled();
    expect(screen.getByText(m.empty)).toBeInTheDocument();
    expect(api.calls('GET', '/tasks/export')).toHaveLength(0);
  });

  it('失敗：設計の文言を出し、もう一度押せる。保存は始めない', async () => {
    let n = 0;
    const { user: u } = setup('member', {
      'GET /tasks/export': () => (n++ === 0 ? problemResponse(500, 'INTERNAL_ERROR') : csv()),
    });
    await u.click(await exportButton(2));
    expect(await screen.findByRole('alert')).toHaveTextContent(m.failed);
    expect(saved).toHaveLength(0);
    await u.click(screen.getByRole('button', { name: new RegExp(`^${m.button(2)}`) }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(screen.queryByText(m.failed)).not.toBeInTheDocument();
  });

  it('回数制限（429。同時の出力・1分あたりの回数）：待ってから押し直す案内を出し、保存は始めない。待てば出せる', async () => {
    let n = 0;
    const { user: u } = setup('member', {
      'GET /tasks/export': () =>
        n++ === 0 ? problemResponse(429, 'RATE_LIMITED', {}, { 'Retry-After': '30' }) : csv(),
    });
    await u.click(await exportButton(2));
    expect(await screen.findByRole('alert')).toHaveTextContent(m.rateLimited);
    expect(saved).toHaveLength(0);
    await u.click(screen.getByRole('button', { name: new RegExp(`^${m.button(2)}`) }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(screen.queryByText(m.rateLimited)).not.toBeInTheDocument();
  });

  it('応答が CSV でない（中継装置の HTML など）ときは保存せず失敗にする', async () => {
    const { user: u } = setup('member', {
      'GET /tasks/export': () =>
        new Response('<html>x</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    });
    await u.click(await exportButton(2));
    expect(await screen.findByRole('alert')).toHaveTextContent(m.failed);
    expect(saved).toHaveLength(0);
  });

  it('危険なファイル名（パスの混入）は使わず、端末の時刻から作った名前にする', async () => {
    const { user: u } = setup('member', {
      'GET /tasks/export': () => csv('../../evil.csv'),
    });
    await u.click(await exportButton(2));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.download).toMatch(/^tasks-\d{8}-\d{4}\.csv$/);
  });

  it('閲覧者・スマートフォンでも出せる（権限は全員）', async () => {
    setPhone(true);
    const { api, user: u } = setup('viewer');
    await u.click(await exportButton(2));
    await waitFor(() => expect(api.calls('GET', '/tasks/export')).toHaveLength(1));
  });
});
