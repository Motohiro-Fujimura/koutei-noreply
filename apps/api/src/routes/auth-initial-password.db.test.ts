/**
 * 初期パスワードの期限（REQ-058。72 時間）の境界の結合試験（TC-158）。試験用 DB に対して実際のアプリを呼ぶ。
 * 時計は試験用の時計（t.clock）を進める。実行：pnpm --filter @app/api test:db
 * 注：時計は実時間に連動するため、境界は「期限の 1 分前」「期限の 1 分後」で確かめる（期限ちょうどの
 * ミリ秒の境界は単体試験 auth/sessions.test.ts が確かめている）。
 * 時計を進めると管理者のセッションが切れるので、管理者の操作の前に、そのつど管理者を作り直す。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  advance,
  call,
  createTestApp,
  login,
  uniqueSuffix,
  type TestApp,
} from '../test-support/db-app.js';
import { api, expectProblem, newAdmin } from '../test-support/api.js';

let t: TestApp;
const STRONG = 'Initial-Passw0rd-42';
const MIN = 60_000;
const HOUR = 3_600_000;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const attempt = (loginId: string, password: string) =>
  call(t, { method: 'POST', url: '/api/v1/auth/login', body: { loginId, password } });

async function register(): Promise<{ id: string; loginId: string; expires: number }> {
  const admin = await newAdmin(t);
  const s = uniqueSuffix();
  const loginId = `init-${s}`;
  const r = await api(t, 'POST', '/users', admin.l, {
    loginId,
    displayName: `初期-${s}`,
    role: 'member',
    initialPassword: STRONG,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { id: r.body.id, loginId, expires: Date.parse(r.body.initialPasswordExpiresAt) };
}

describe('TC-158：初期パスワードの 72 時間の境界', () => {
  it('[TC-158a] 登録で付く期限は登録時刻の 72 時間後。71 時間 59 分後は入れる（パスワード変更待ち）', async () => {
    const before = t.clock.now().getTime();
    const u = await register();
    expect(Math.abs(u.expires - (before + 72 * HOUR))).toBeLessThan(10_000);
    advance(t, 71 * HOUR + 59 * MIN);
    const ok = await attempt(u.loginId, STRONG);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.state).toBe('password_change_required');
  });

  it('[TC-158b] 72 時間 1 分後は INITIAL_PASSWORD_EXPIRED（パスワードが正しいときだけ。誤りは LOGIN_FAILED）', async () => {
    const u = await register();
    advance(t, 72 * HOUR + MIN);
    expectProblem(await attempt(u.loginId, 'Wrong-Passw0rd-1'), 401, 'LOGIN_FAILED');
    expectProblem(await attempt(u.loginId, STRONG), 401, 'INITIAL_PASSWORD_EXPIRED');
  });

  it('[TC-158c] 管理者が再設定すると、期限は再設定の時刻の 72 時間後になり、期限切れだった利用者が再びログインできる', async () => {
    const u = await register();
    advance(t, 73 * HOUR);
    expectProblem(await attempt(u.loginId, STRONG), 401, 'INITIAL_PASSWORD_EXPIRED');
    const admin = await newAdmin(t); // 時計を進めたので管理者を作り直す
    const before = t.clock.now().getTime();
    const reset = await api(t, 'POST', `/users/${u.id}/password-reset`, admin.l, {
      version: 1,
      initialPassword: 'Second-Passw0rd-77',
    });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    const expires = Date.parse(reset.body.initialPasswordExpiresAt);
    expect(Math.abs(expires - (before + 72 * HOUR))).toBeLessThan(10_000);
    expect((await attempt(u.loginId, 'Second-Passw0rd-77')).status).toBe(200);
    advance(t, 72 * HOUR + MIN);
    expectProblem(await attempt(u.loginId, 'Second-Passw0rd-77'), 401, 'INITIAL_PASSWORD_EXPIRED');
  });

  it('[TC-158d] 自分で変えたパスワードには期限が付かない（100 時間後でもログインできる）', async () => {
    const u = await register();
    const l = await login(t, {
      id: u.id,
      loginId: u.loginId,
      displayName: '',
      password: STRONG,
      role: 'member',
    });
    const changed = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/password',
      sid: l.sid,
      csrf: l.csrf,
      body: { currentPassword: STRONG, newPassword: 'Brand-New-Passw0rd-7' },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const row = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row).toMatchObject({ mustChangePassword: false, initialPasswordExpiresAt: null });
    advance(t, 100 * HOUR);
    expect((await attempt(u.loginId, 'Brand-New-Passw0rd-7')).status).toBe(200);
  });
});
