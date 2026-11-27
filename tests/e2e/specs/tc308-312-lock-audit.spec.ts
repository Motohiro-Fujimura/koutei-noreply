/**
 * TC-308（NFR-008）5 回続けて失敗した ID は 15 分ログインできない（6 回目は正しいパスワードでも拒否）。15 分後（DB の時刻を進めて）は入れる。
 * TC-312（NFR-012）ログインの成功・失敗が audit_logs に残り、アプリ用のロール（app_user）では更新・削除できない。
 * 画面を経由せず API を直接呼ぶ（画面の経由は TC-201・202）。対象は koutei_e2e だけ。実行時間は数秒。
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { request as pwRequest } from '@playwright/test';
import { sql } from '../support/db.js';
import { API_DIR, WEB_ORIGIN, assertE2eDatabase, e2eDatabaseUrls } from '../support/env.js';
import { expect, test } from '../fixtures/index.js';

interface PgClient {
  connect(): Promise<void>;
  query(text: string): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
  end(): Promise<void>;
}
const requireFromApi = createRequire(resolve(API_DIR, 'package.json'));
const { Client } = requireFromApi('pg') as {
  Client: new (c: { connectionString: string }) => PgClient;
};

async function login(
  loginId: string,
  password: string,
): Promise<{ status: number; code?: string }> {
  const ctx = await pwRequest.newContext({ baseURL: WEB_ORIGIN });
  try {
    const res = await ctx.post('/api/v1/auth/login', {
      data: { loginId, password },
      headers: { Origin: WEB_ORIGIN },
    });
    const body = (await res.json().catch(() => ({}))) as { code?: string };
    return { status: res.status(), ...(body.code === undefined ? {} : { code: body.code }) };
  } finally {
    await ctx.dispose();
  }
}

test.describe('[TC-308・312] ログインのロックと監査ログ', () => {
  test('[TC-308] 5 回失敗で 15 分ロック。ロック中は正しいパスワードも拒否、15 分後は入れる', async ({
    accounts,
  }) => {
    const a = accounts.memberA;
    for (let i = 1; i <= 5; i++) {
      const r = await login(a.loginId, `wrong-${i}-Passw0rd-xxx`);
      expect(r.status, `失敗 ${i} 回目`).toBe(401);
    }
    const locked = await login(a.loginId, a.password);
    expect(locked.status).toBe(401);
    expect(locked.code).toBe('ACCOUNT_LOCKED');

    const rows = await sql(
      `SELECT extract(epoch FROM (locked_until - now()))::int AS remain, failed_count AS n
         FROM login_throttles WHERE locked_until IS NOT NULL`,
    );
    expect(rows).toHaveLength(1);
    const remain = Number(rows[0]?.['remain']);
    expect(remain).toBeGreaterThan(14 * 60);
    expect(remain).toBeLessThanOrEqual(15 * 60);

    // 15 分が過ぎたことにする（E2E 専用 DB の時刻の操作）
    await sql(`UPDATE login_throttles SET locked_until = now() - interval '1 second'`);
    const ok = await login(a.loginId, a.password);
    expect(ok.status).toBe(200);
  });

  test('[TC-312] ログインの失敗・成功が監査ログに残り、アプリ用のロールは更新・削除できない', async ({
    accounts,
  }) => {
    const a = accounts.memberB;
    await login(a.loginId, 'wrong-Passw0rd-xxxx');
    await login(a.loginId, a.password);
    const rows = await sql(
      `SELECT result, occurred_at IS NOT NULL AS has_time
         FROM audit_logs
        WHERE action = 'auth.login'
          AND (target_id = (SELECT id::text FROM users WHERE login_id = $1)
               OR actor_user_id = (SELECT id FROM users WHERE login_id = $1))
        ORDER BY id DESC LIMIT 2`,
      [a.loginId],
    );
    expect(rows.length).toBe(2);
    expect(rows.map((r) => r['result']).sort()).toEqual(['failure', 'success']);
    expect(rows.every((r) => r['has_time'] === true)).toBe(true);
    // パスワード（正しいもの・間違えて送ったもの）は監査ログのどの列にも入らない。行全体の文字列表現で探す（LIKE の % ・ _ に影響されない。SECG-003）
    for (const secret of [a.password, 'wrong-Passw0rd-xxxx']) {
      const leaked = await sql(
        `SELECT count(*)::int AS n FROM audit_logs x WHERE strpos(x::text, $1) > 0`,
        [secret],
      );
      expect(leaked[0]?.['n']).toBe(0);
    }

    // アプリ用ロール（app_user）：追記だけ。更新・削除・全削除は拒否（permission denied＝42501）
    const { appUrl } = e2eDatabaseUrls();
    assertE2eDatabase(appUrl);
    const c = new Client({ connectionString: appUrl });
    await c.connect();
    try {
      for (const stmt of [
        `UPDATE audit_logs SET result = 'success'`,
        `DELETE FROM audit_logs`,
        `TRUNCATE audit_logs`,
        `UPDATE change_histories SET new_value = new_value`,
        `DELETE FROM change_histories`,
      ]) {
        await expect(c.query(stmt), stmt).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      await c.end();
    }
  });
});
