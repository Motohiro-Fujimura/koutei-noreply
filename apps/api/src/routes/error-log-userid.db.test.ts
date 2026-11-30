/**
 * 有効なセッションを持つ要求（制限状態を含む）のエラーのログに、利用者の内部 ID が出ること（BUG-013・NFR-013・DES-022）。
 *  - 有効なセッションを持つ要求（制限状態を含む）の 4xx（権限・CSRF・見つからない・再認証切れ）に userId が入る。
 *  - Cookie なし・無効化・失効したセッション（401）には入らない。
 *  - 表示名・ログイン ID・セッション ID・CSRF トークンは出ない。
 * 実行：pnpm --filter @app/api test:db
 */
import { Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  advance,
  createTestApp,
  call,
  createUser,
  login,
  type TestApp,
} from '../test-support/db-app.js';
import { api, newAdmin, newUser, type Actor } from '../test-support/api.js';

const lines: string[] = [];
const sink = new Writable({
  write(chunk: Buffer, _e, cb) {
    lines.push(
      ...chunk
        .toString('utf8')
        .split('\n')
        .filter((l) => l !== ''),
    );
    cb();
  },
});

function rejected(from: number, code: string): Record<string, unknown>[] {
  return lines
    .slice(from)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((o) => o['msg'] === 'request rejected' && o['errorCode'] === code);
}

/** 利用者の識別・認証の値（ログイン ID・表示名・sid・CSRF）が、ログに出ていないこと。 */
function expectNoSecrets(from: number, a: Actor, ...extra: string[]): void {
  const out = lines.slice(from).join('\n');
  for (const secret of [a.user.loginId, a.user.displayName, a.l.sid, a.l.csrf, ...extra]) {
    expect(out).not.toContain(secret);
  }
}

let t: TestApp;
let admin: Actor;
let member: Actor;

beforeAll(async () => {
  t = await createTestApp({ logSink: sink });
  admin = await newAdmin(t);
  member = await newUser(t, 'member');
});

afterAll(async () => {
  await t.close();
});

describe('エラーのログの利用者 ID（BUG-013）', () => {
  it('権限エラー（403 FORBIDDEN）の行に、その利用者の ID が入る。秘密は出ない', async () => {
    const from = lines.length;
    await api(t, 'GET', '/users', member.l);
    const [row] = rejected(from, 'FORBIDDEN');
    expect(row?.['userId']).toBe(member.user.id);
    expectNoSecrets(from, member);
  });

  it('CSRF トークンの誤り（403）でも、セッションが有効なら ID が入る', async () => {
    const from = lines.length;
    await call(t, {
      method: 'POST',
      url: '/api/v1/projects',
      sid: admin.l.sid,
      csrf: 'wrong-token',
      body: {},
    });
    const [row] = rejected(from, 'CSRF_TOKEN_INVALID');
    expect(row?.['userId']).toBe(admin.user.id);
    expectNoSecrets(from, admin, 'wrong-token');
  });

  it('見つからない（404）の行にも ID が入る', async () => {
    const from = lines.length;
    await api(t, 'GET', `/projects/${randomUUID()}`, admin.l);
    const rows = rejected(from, 'NOT_FOUND');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]?.['userId']).toBe(admin.user.id);
    expectNoSecrets(from, admin);
  });

  it('未認証（401）の行には userId を入れない', async () => {
    const from = lines.length;
    await api(t, 'GET', '/users', null);
    const rows = rejected(from, 'UNAUTHENTICATED');
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r).not.toHaveProperty('userId');
  });
  it('無効化した利用者のセッション（UNAUTHENTICATED）には userId を入れない（RVF-098）', async () => {
    const u = await newUser(t, 'member');
    await t.owner.user.update({ where: { id: u.user.id }, data: { isActive: false } });
    const from = lines.length;
    await api(t, 'GET', '/users', u.l);
    const rows = rejected(from, 'UNAUTHENTICATED');
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r).not.toHaveProperty('userId');
  });

  it('第二要素の確認前の制限状態（MFA_VERIFICATION_REQUIRED）の行には ID が入る（RVF-098）', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    const from = lines.length;
    await api(t, 'GET', '/users', l);
    const [row] = rejected(from, 'MFA_VERIFICATION_REQUIRED');
    expect(row?.['userId']).toBe(u.id);
  });

  // 時計を進めたままにするので、このファイルの最後に置く（あとに置くと、ほかの試験のセッションの期限に響く）。
  it('再認証切れ（REAUTH_REQUIRED）の行に ID が入る（SEC-215）', async () => {
    const a = await newAdmin(t);
    const target = await createUser(t, { role: 'member' });
    advance(t, 5 * 60_000 + 1_000);
    const from = lines.length;
    await api(t, 'POST', `/users/${target.id}/password-reset`, a.l, {
      version: 1,
      initialPassword: 'Another-Passw0rd-9',
    });
    const [row] = rejected(from, 'REAUTH_REQUIRED');
    expect(row?.['userId']).toBe(a.user.id);
  });
});
