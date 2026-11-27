/**
 * TC-310（NFR-010）権限の判定：画面を経由しない直接のリクエスト。
 * 権限表（@app/shared の PERMISSIONS。API 66 本）の × のセルと未認証を、実サーバーへ直接送って確かめる。
 *  - 立場：担当者・閲覧者・非メンバー（権限の列は担当者と同じ）の 3 つにログインして × の API を呼ぶ → 403 かつ code が FORBIDDEN（SECG-001。
 *    セッションの状態・CSRF・再認証の 403 は code が違うので、ロールの判定で拒否されたことまで確かめる）
 *  - 未認証：公開（public）・ログアウト以外の全 API → 401 かつ code が UNAUTHENTICATED
 *  - どちらも、要求の前後で業務データのテーブルの内容が変わらないこと（ハッシュ比較）
 * 管理者の ○、○(M)（メンバーの範囲）の動作は、DB 試験 permissions.db.test.ts が全セルで確かめている（結合）。
 * ここでは「実サーバー・実の Cookie・実の CSRF」を通しても拒否が変わらないことを確かめる。
 * 対象は koutei_e2e だけ。実行：pnpm e2e -- tests/e2e/specs/tc310-permission-matrix.spec.ts
 */
import { request as pwRequest } from '@playwright/test';
import { PERMISSIONS } from '../../../packages/shared/src/permissions.js';
import { apiOf } from '../support/api.js';
import { sql } from '../support/db.js';
import { API_ORIGIN, WEB_ORIGIN } from '../support/env.js';
import { expect, test } from '../fixtures/index.js';

const NO_SUCH = '00000000-0000-4000-8000-000000000000';
const fill = (path: string): string => path.replace(/\{[^}]+\}/g, NO_SUCH);

const TABLES = [
  'users',
  'categories',
  'projects',
  'project_members',
  'processes',
  'statuses',
  'settings',
  'notices',
  'tasks',
  'change_histories',
  'csv_imports',
  'csv_import_rows',
] as const;

/** 業務データのテーブルの内容のハッシュ。拒否された要求で何も変わらないことの確認に使う。 */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of TABLES) {
    const rows = await sql(
      `SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '' ORDER BY x::text)), '') AS h FROM ${t} x`,
    );
    out[t] = `${String(rows[0]?.['n'])}:${String(rows[0]?.['h'])}`;
  }
  return out;
}

const denyCells = PERMISSIONS.filter((p) => p.member === 'deny' || p.viewer === 'deny');
const authRequired = PERMISSIONS.filter(
  (p) => !('public' in p && p.public) && !('optionalSession' in p && p.optionalSession),
);

/** 認証系の回数制限（接続元 IP ごとに 1 分 20 回）の窓の長さ（秒）。 */
const AUTH_WINDOW_S = 61;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test.describe('[TC-310] 権限の直接要求（NFR-010）', () => {
  // 認証系の API を呼んだ試験の後だけ、回数制限の窓が明けるまで待つ（後続の試験のログインが 429 にならないように）。
  // 待つ長さは、最初の認証系の要求からの残り（固定ではない）。429 を受けたときは Retry-After に従う。
  let firstAuthCallAt: number | null = null;
  const noteAuthCall = (path: string): void => {
    if (path.startsWith('/auth/') && firstAuthCallAt === null) firstAuthCallAt = Date.now();
  };
  test.afterEach(async () => {
    if (firstAuthCallAt !== null) {
      const rest = AUTH_WINDOW_S * 1000 - (Date.now() - firstAuthCallAt);
      if (rest > 0) await sleep(rest);
    }
    firstAuthCallAt = null;
  });

  test.setTimeout(300_000);

  test('[TC-310] 表の件数：66 本が載っている', () => {
    expect(PERMISSIONS).toHaveLength(66);
  });

  for (const key of ['memberA', 'viewer', 'outsider'] as const) {
    test(`[TC-310] ${key}：× のセルはすべて 403 FORBIDDEN（code も FORBIDDEN）で、データは変わらない`, async ({
      page,
      loginAs,
      accounts,
    }) => {
      await loginAs(page, key);
      const api = apiOf(page);
      const role = accounts[key].role === 'viewer' ? 'viewer' : 'member';
      const cells = denyCells.filter((p) => p[role] === 'deny');
      expect(cells.length).toBeGreaterThan(0);
      const before = await snapshot();
      const failures: string[] = [];
      for (const p of cells) {
        const send = () => api.call(p.method, fill(p.path), p.method === 'GET' ? undefined : {});
        noteAuthCall(p.path);
        let r = await send();
        if (r.status === 429) {
          await sleep((r.retryAfterSeconds ?? AUTH_WINDOW_S) * 1000);
          r = await send();
        }
        // 手前の段（セッションの状態・CSRF・再認証）の 403 でなく、ロールの判定（FORBIDDEN）で拒否されたことまで確かめる
        const code = (r.body as { code?: string } | null)?.code;
        if (r.status !== 403 || code !== 'FORBIDDEN') {
          failures.push(`#${p.id} ${p.method} ${p.path} → ${r.status} ${code ?? '-'}`);
        }
      }
      expect(failures, `403 FORBIDDEN にならなかった API（${role}）`).toEqual([]);
      expect(await snapshot()).toEqual(before);
    });
  }

  test('[TC-310] 未認証：公開・ログアウト以外の全 API は 401 UNAUTHENTICATED で、データは変わらない', async () => {
    const before = await snapshot();
    const ctx = await pwRequest.newContext({ baseURL: API_ORIGIN });
    const failures: string[] = [];
    try {
      for (const p of authRequired) {
        const send = () =>
          ctx.fetch(`/api/v1${fill(p.path)}`, {
            method: p.method,
            headers: { Origin: WEB_ORIGIN },
            ...(p.method === 'GET' ? {} : { data: {} }),
          });
        noteAuthCall(p.path);
        let res = await send();
        if (res.status() === 429) {
          await sleep((Number(res.headers()['retry-after']) || AUTH_WINDOW_S) * 1000);
          res = await send();
        }
        const code = ((await res.json().catch(() => ({}))) as { code?: string }).code;
        if (res.status() !== 401 || code !== 'UNAUTHENTICATED') {
          failures.push(`#${p.id} ${p.method} ${p.path} → ${res.status()} ${code ?? '-'}`);
        }
      }
    } finally {
      await ctx.dispose();
    }
    expect(failures, '401 UNAUTHENTICATED にならなかった API').toEqual([]);
    expect(await snapshot()).toEqual(before);
  });
});
