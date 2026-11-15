/**
 * 差し戻し（インクリメント1）の確認：管理者の無効化・再有効化の再認証と通知（SEC-056）、実行者の再確認（RV1-007）、
 * 一意制約の競合の項目つきエラー（RV1-006）、匿名化でのロック行の削除（SEC-061）。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findSqlState } from '../db/sql-state.js';
import { uniqueViolationFields } from '../db/unique-violation.js';
import {
  advance,
  call,
  createTestApp,
  createUser,
  loginAdmin,
  loginKeyOf,
  totpAt,
  uniqueSuffix,
  type LoggedIn,
  type Reply,
  type TestApp,
  type TestUser,
} from '../test-support/db-app.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

function expectProblem(r: Reply, status: number, code: string) {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  expect(r.body.code).toBe(code);
}

const api = (method: 'GET' | 'POST' | 'PATCH', path: string, l: LoggedIn, body?: unknown) =>
  call(t, {
    method,
    url: `/api/v1${path}`,
    sid: l.sid,
    csrf: l.csrf,
    ...(body === undefined ? {} : { body }),
  });

async function newAdmin(): Promise<{ u: TestUser; l: LoggedIn }> {
  const u = await createUser(t, { role: 'admin', enrolled: true });
  return { u, l: await loginAdmin(t, u) };
}

const makeReauthStale = (): void => advance(t, 5 * 60_000 + 1_000);

async function reauth(admin: TestUser, l: LoggedIn): Promise<void> {
  const r = await api('POST', '/auth/reauth', l, { code: totpAt(t, admin.totpSecret as Buffer) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

const adminEvents = (targetId: string) =>
  t.owner.auditLog.findMany({
    where: { targetId, action: 'security.admin_event' },
    orderBy: { id: 'asc' },
  });

describe('SEC-056（C-26 案B）：管理者の無効化・再有効化は再認証と通知を要する', () => {
  it('対象が管理者：再認証がなければ 403 REAUTH_REQUIRED、何も変わらない', async () => {
    const { u: actor, l } = await newAdmin();
    const target = await createUser(t, { role: 'admin', enrolled: true });
    makeReauthStale();
    const r = await api('POST', `/users/${target.id}/deactivate`, l, { version: 1 });
    expectProblem(r, 403, 'REAUTH_REQUIRED');
    expect((await t.owner.user.findUniqueOrThrow({ where: { id: target.id } })).isActive).toBe(
      true,
    );
    expect(await adminEvents(target.id)).toEqual([]);
    expect(actor.id).not.toBe(target.id);
  });

  it('再認証の後は成功し、admin_deactivated・admin_reactivated の通知の元が残る', async () => {
    const { u: actor, l } = await newAdmin();
    const target = await createUser(t, { role: 'admin', enrolled: true });
    makeReauthStale();
    await reauth(actor, l);
    const off = await api('POST', `/users/${target.id}/deactivate`, l, { version: 1 });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body).toMatchObject({ isActive: false, version: 2 });
    expect((await adminEvents(target.id)).map((e) => e.detail)).toEqual([
      { event: 'admin_deactivated' },
    ]);

    makeReauthStale();
    expectProblem(
      await api('POST', `/users/${target.id}/activate`, l, { version: 2 }),
      403,
      'REAUTH_REQUIRED',
    );
    await reauth(actor, l);
    const on = await api('POST', `/users/${target.id}/activate`, l, { version: 2 });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const events = await adminEvents(target.id);
    expect(events.map((e) => e.detail)).toEqual([
      { event: 'admin_deactivated' },
      { event: 'admin_reactivated' },
    ]);
    expect(events.every((e) => e.actorUserId === actor.id && e.result === 'success')).toBe(true);
  });

  it('対象が担当者・閲覧者：再認証は要らず、通知の元も書かない（従来どおり）', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { role: 'member' });
    makeReauthStale();
    const r = await api('POST', `/users/${x.id}/deactivate`, l, { version: 1 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await adminEvents(x.id)).toEqual([]);
  });
});

describe('RV1-007：書き込みの中で実行者がまだ有効な管理者かを確かめ直す', () => {
  it('管理者 A・B が同時に互いを降格しても、両方は成功しない（管理者が0人にならない）', async () => {
    const a = await newAdmin();
    const b = await newAdmin();
    const [ra, rb] = await Promise.all([
      api('PATCH', `/users/${b.u.id}`, a.l, { version: 1, role: 'member' }),
      api('PATCH', `/users/${a.u.id}`, b.l, { version: 1, role: 'member' }),
    ]);
    const ok = [ra, rb].filter((r) => r.status === 200);
    expect(ok.length, JSON.stringify([ra.body, rb.body])).toBe(1);
    const loser = ra.status === 200 ? rb : ra;
    expect([401, 403]).toContain(loser.status);
    const roles = await t.owner.user.findMany({
      where: { id: { in: [a.u.id, b.u.id] } },
      select: { role: true },
    });
    expect(roles.filter((r) => r.role === 'admin')).toHaveLength(1);
  });

  it('管理者が互いを同時に無効化しても、片方しか成功しない', async () => {
    const a = await newAdmin();
    const b = await newAdmin();
    const [ra, rb] = await Promise.all([
      api('POST', `/users/${b.u.id}/deactivate`, a.l, { version: 1 }),
      api('POST', `/users/${a.u.id}/deactivate`, b.l, { version: 1 }),
    ]);
    expect([ra, rb].filter((r) => r.status === 200)).toHaveLength(1);
    const rows = await t.owner.user.findMany({
      where: { id: { in: [a.u.id, b.u.id] } },
      select: { isActive: true },
    });
    expect(rows.filter((r) => r.isActive)).toHaveLength(1);
  });
});

describe('RV1-006：一意制約の違反から項目つきエラーを作る', () => {
  const data = (loginId: string, displayName: string) => ({
    loginId,
    displayName,
    role: 'member' as const,
    passwordHash: '!x',
  });

  it('ログイン ID の重複は loginId、表示名の重複は displayName（制約名から決める）', async () => {
    const s = uniqueSuffix();
    await t.owner.user.create({ data: data(`dup-${s}`, `重複-${s}`) });
    const errId = await t.owner.user.create({ data: data(`dup-${s}`, `別-${s}`) }).catch((e) => e);
    expect(findSqlState(errId)).toBe('23505');
    expect(uniqueViolationFields(errId)).toEqual(['loginId']);
    const errName = await t.owner.user
      .create({ data: data(`other-${s}`, `重複-${s}`) })
      .catch((e) => e);
    expect(findSqlState(errName)).toBe('23505');
    expect(uniqueViolationFields(errName)).toEqual(['displayName']);
  });

  it('制約名が読み取れない例外・違反でない例外は空（呼び出し側が項目なしの 409 にする）', () => {
    expect(uniqueViolationFields(new Error('boom'))).toEqual([]);
    expect(uniqueViolationFields(null)).toEqual([]);
  });
});

describe('SEC-061：匿名化で元のログイン ID の試行の行を消す', () => {
  it('匿名化の後、元のログイン ID の login_throttles の行は残らない', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { role: 'member' });
    const key = loginKeyOf(t.config.auth.loginKeyHmacKey, x.loginId);
    expect(
      (
        await call(t, {
          method: 'POST',
          url: '/api/v1/auth/login',
          body: { loginId: x.loginId, password: 'Wrong-Passw0rd-1' },
        })
      ).status,
    ).toBe(401);
    expect(await t.owner.loginThrottle.count({ where: { loginKey: key } })).toBe(1);
    expect((await api('POST', `/users/${x.id}/deactivate`, l, { version: 1 })).status).toBe(200);
    const r = await api('POST', `/users/${x.id}/anonymize`, l, { version: 2 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await t.owner.loginThrottle.count({ where: { loginKey: key } })).toBe(0);
  });
});
