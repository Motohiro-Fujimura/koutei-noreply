/**
 * ユーザー管理 API（API 4.2 #9〜#18）の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { userSchema } from '@app/shared';
import {
  advance,
  call,
  createTestApp,
  createUser,
  dump,
  DEFAULT_PASSWORD,
  login,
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

const U = '/api/v1/users';
const STRONG = 'Initial-Passw0rd-42';

function expectProblem(r: Reply, status: number, code: string) {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  expect(r.headers['content-type']).toContain('application/problem+json');
  expect(r.body.code).toBe(code);
}

type Method = 'GET' | 'POST' | 'PATCH';
const api = (method: Method, path: string, l: LoggedIn, body?: unknown, extra: object = {}) =>
  call(t, {
    method,
    url: `/api/v1${path}`,
    sid: l.sid,
    csrf: l.csrf,
    ...(body === undefined ? {} : { body }),
    ...extra,
  });

/** 管理者（第二要素を登録済み）を作り、第二要素の確認まで済ませたセッション（直後の5分は再認証済み）。 */
async function newAdmin(): Promise<{ u: TestUser; l: LoggedIn }> {
  const u = await createUser(t, { role: 'admin', enrolled: true });
  return { u, l: await loginAdmin(t, u) };
}

/** 再認証の有効期限（5分）を過ぎた状態にする。 */
const makeReauthStale = (): void => advance(t, 5 * 60_000 + 1_000);

async function reauth(admin: TestUser, l: LoggedIn): Promise<void> {
  const r = await api('POST', '/auth/reauth', l, { code: totpAt(t, admin.totpSecret as Buffer) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

async function userRow(id: string) {
  return t.owner.user.findUniqueOrThrow({ where: { id } });
}

const auditOf = (targetId: string, action: string) =>
  t.owner.auditLog.findMany({ where: { targetId, action }, orderBy: { id: 'asc' } });

const keyOf = (u: TestUser) => loginKeyOf(t.config.auth.loginKeyHmacKey, u.loginId);

describe('認可：管理者専用の API', () => {
  const adminOnly: [Method, (id: string) => string, unknown][] = [
    ['GET', () => U, undefined],
    [
      'POST',
      () => U,
      { loginId: 'abc-def', displayName: 'x', role: 'member', initialPassword: STRONG },
    ],
    ['GET', (id) => `${U}/${id}`, undefined],
    ['PATCH', (id) => `${U}/${id}`, { version: 1, displayName: 'y' }],
    ['POST', (id) => `${U}/${id}/deactivate`, { version: 1 }],
    ['POST', (id) => `${U}/${id}/activate`, { version: 1 }],
    ['POST', (id) => `${U}/${id}/password-reset`, { version: 1, initialPassword: STRONG }],
    ['POST', (id) => `${U}/${id}/mfa-reset`, { version: 1 }],
    ['POST', (id) => `${U}/${id}/anonymize`, { version: 1 }],
  ];

  it.each(['member', 'viewer'] as const)(
    '%s は 9〜17 のすべてが 403 FORBIDDEN（対象の有無によらず同じ）',
    async (role) => {
      const u = await createUser(t, { role });
      const l = await login(t, u);
      const target = await createUser(t);
      for (const [method, path, body] of adminOnly) {
        for (const id of [target.id, '00000000-0000-4000-8000-000000000000']) {
          const r = await call(t, {
            method,
            url: path(id).replace('/api/v1', '/api/v1').startsWith('/api/v1')
              ? path(id)
              : `/api/v1${path(id)}`,
            sid: l.sid,
            csrf: l.csrf,
            ...(body === undefined ? {} : { body }),
          });
          expectProblem(r, 403, 'FORBIDDEN');
        }
      }
    },
  );

  it('未ログインは 401。CSRF トークンのない変更は 403 CSRF_TOKEN_INVALID（権限の判定より前）', async () => {
    expectProblem(await call(t, { method: 'GET', url: U }), 401, 'UNAUTHENTICATED');
    const { l } = await newAdmin();
    expectProblem(
      await call(t, {
        method: 'POST',
        url: U,
        sid: l.sid,
        body: { loginId: 'abc-def', displayName: 'x', role: 'member', initialPassword: STRONG },
      }),
      403,
      'CSRF_TOKEN_INVALID',
    );
    expectProblem(
      await call(t, { method: 'POST', url: U, sid: l.sid, csrf: 'x'.repeat(43), body: {} }),
      403,
      'CSRF_TOKEN_INVALID',
    );
  });

  it('管理者でも、第二要素の確認が済むまでは 403 MFA_VERIFICATION_REQUIRED', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    expectProblem(await api('GET', '/users', l), 403, 'MFA_VERIFICATION_REQUIRED');
  });

  it('GET は「操作」に数える：最後の操作の時刻の更新は60秒に1回まで', async () => {
    const { u, l } = await newAdmin();
    const before = (await t.owner.session.findFirstOrThrow({ where: { userId: u.id } }))
      .lastActivityAt;
    advance(t, 30_000);
    await api('GET', '/users', l);
    expect(
      (
        await t.owner.session.findFirstOrThrow({ where: { userId: u.id } })
      ).lastActivityAt.getTime(),
    ).toBe(before.getTime());
    advance(t, 31_000);
    await api('GET', '/users', l);
    expect(
      (
        await t.owner.session.findFirstOrThrow({ where: { userId: u.id } })
      ).lastActivityAt.getTime(),
    ).toBeGreaterThan(before.getTime());
  });

  it('拒否した要求は「操作」に数えない（CSRF 不一致でセッションを延ばせない）', async () => {
    const { u, l } = await newAdmin();
    const before = (await t.owner.session.findFirstOrThrow({ where: { userId: u.id } }))
      .lastActivityAt;
    advance(t, 120_000);
    expectProblem(
      await call(t, { method: 'POST', url: U, sid: l.sid, csrf: 'x'.repeat(43), body: {} }),
      403,
      'CSRF_TOKEN_INVALID',
    );
    expect(
      (
        await t.owner.session.findFirstOrThrow({ where: { userId: u.id } })
      ).lastActivityAt.getTime(),
    ).toBe(before.getTime());
  });
});

describe('#9 GET /users・#11 GET /users/{id}', () => {
  it('一覧は { items }（登録順）。User の形で、パスワード・秘密を含まない', async () => {
    const { l } = await newAdmin();
    const a = await createUser(t, { role: 'member' });
    const b = await createUser(t, { role: 'viewer', mustChangePassword: true });
    const r = await api('GET', '/users', l);
    expect(r.status).toBe(200);
    expect(Object.keys(r.body)).toEqual(['items']);
    const items = r.body.items as { id: string; createdAt: string }[];
    const ia = items.findIndex((x) => x.id === a.id);
    const ib = items.findIndex((x) => x.id === b.id);
    expect(ia).toBeGreaterThanOrEqual(0);
    expect(ib).toBeGreaterThan(ia);
    for (const item of items) {
      expect(Object.keys(userSchema.parse(item)).sort()).toEqual(Object.keys(item).sort());
    }
    const dump = JSON.stringify(r.body);
    expect(dump).not.toMatch(/argon2|passwordHash|totpSecret|enrollCodeHash|csrf/i);
    expect(items[ib]).toMatchObject({
      mustChangePassword: true,
      mfaEnrolled: false,
      role: 'viewer',
      isActive: true,
    });
    expect(items[ib]).toHaveProperty('initialPasswordExpiresAt');
  });

  it('詳細：200／存在しない ID・UUID でない ID は 404', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { role: 'admin', enrolled: true });
    const ok = await api('GET', `/users/${x.id}`, l);
    expect(ok.status).toBe(200);
    expect(userSchema.parse(ok.body)).toMatchObject({ id: x.id, role: 'admin', mfaEnrolled: true });
    expectProblem(
      await api('GET', '/users/00000000-0000-4000-8000-000000000000', l),
      404,
      'NOT_FOUND',
    );
    expectProblem(await api('GET', '/users/not-a-uuid', l), 404, 'NOT_FOUND');
  });
});

describe('#10 POST /users', () => {
  const body = (over: object = {}) => {
    const s = uniqueSuffix();
    return {
      loginId: `new-${s}`,
      displayName: `新規-${s}`,
      role: 'member',
      initialPassword: STRONG,
      ...over,
    };
  };

  it('担当者を登録：201・User（mustChangePassword・72時間の期限）。パスワードは応答にも DB の平文にもない', async () => {
    const { l } = await newAdmin();
    const b = body();
    const r = await api('POST', '/users', l, b);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const user = userSchema.parse(r.body);
    expect(user).toMatchObject({
      loginId: b.loginId,
      displayName: b.displayName,
      role: 'member',
      isActive: true,
      mustChangePassword: true,
      mfaEnrolled: false,
      version: 1,
      anonymizedAt: null,
    });
    expect(r.body).not.toHaveProperty('enrollmentCode');
    const ms = Date.parse(user.initialPasswordExpiresAt ?? '') - t.clock.now().getTime();
    expect(Math.abs(ms - 72 * 3_600_000)).toBeLessThan(5_000);
    expect(JSON.stringify(r.body)).not.toContain(STRONG);
    const row = await userRow(user.id);
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.mfaEnrollCodeHash).toBeNull();
    const [log] = await auditOf(user.id, 'user.create');
    expect(log).toMatchObject({ result: 'success', detail: { role: 'member' } });
    expect(dump(log)).not.toContain(STRONG);
    // 登録した初期パスワードでログインでき、パスワード変更が必要
    const lg = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/login',
      body: { loginId: b.loginId, password: STRONG },
    });
    expect(lg.body.state).toBe('password_change_required');
  });

  it('ログイン ID・表示名は正規化して保存する（ID は小文字、表示名は NFKC）', async () => {
    const { l } = await newAdmin();
    const s = uniqueSuffix();
    const r = await api('POST', '/users', l, {
      loginId: `  UP-${s}  `,
      displayName: `ＡＢＣ${s}`,
      role: 'viewer',
      initialPassword: STRONG,
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ loginId: `up-${s}`, displayName: `ABC${s}` });
  });

  it('入力の検査：400 VALIDATION_FAILED（項目ごとのコード）', async () => {
    const { l } = await newAdmin();
    const r = await api('POST', '/users', l, {
      loginId: 'A!',
      displayName: '',
      role: 'root',
      initialPassword: 'short',
      extra: 1,
    });
    expectProblem(r, 400, 'VALIDATION_FAILED');
    const byField = Object.fromEntries(
      r.body.errors.map((e: { field: string; code: string }) => [e.field, e.code]),
    );
    expect(byField).toMatchObject({
      loginId: 'INVALID_FORMAT',
      displayName: 'REQUIRED',
      role: 'INVALID_FORMAT',
      extra: 'UNKNOWN_FIELD',
    });
    const weak = await api('POST', '/users', l, body({ initialPassword: 'short' }));
    expectProblem(weak, 400, 'VALIDATION_FAILED');
    expect(weak.body.errors[0]).toMatchObject({
      field: 'initialPassword',
      code: 'PASSWORD_TOO_SHORT',
    });
    const common = await api('POST', '/users', l, body({ initialPassword: 'password1234' }));
    expect(common.body.errors[0].code).toBe('PASSWORD_TOO_COMMON');
    const sameAsId = await api('POST', '/users', l, {
      ...body(),
      loginId: 'longloginid12',
      initialPassword: 'LongLoginId12',
    });
    expect(sameAsId.body.errors.map((e: { code: string }) => e.code)).toContain(
      'PASSWORD_SAME_AS_LOGIN_ID',
    );
    expectProblem(
      await api('POST', '/users', l, body({ displayName: '匿名化済み-9999' })),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await api('POST', '/users', l, body({ displayName: 'a'.repeat(51) })),
      400,
      'VALIDATION_FAILED',
    );
    expect(
      (await api('POST', '/users', l, body({ displayName: 'a'.repeat(50) + '' }))).status,
    ).not.toBe(400); // 50文字（境界）
  });

  it('重複：ログイン ID（大文字小文字違い）・表示名（全角と半角）は 409 DUPLICATE_VALUE（項目つき）', async () => {
    const { l } = await newAdmin();
    const first = body();
    expect((await api('POST', '/users', l, first)).status).toBe(201);
    const dupId = await api('POST', '/users', l, {
      ...body(),
      loginId: first.loginId.toUpperCase(),
    });
    expectProblem(dupId, 409, 'DUPLICATE_VALUE');
    expect(dupId.body.errors).toEqual([
      expect.objectContaining({ field: 'loginId', code: 'DUPLICATE' }),
    ]);
    const fullWidth = first.displayName.replace(/[A-Za-z0-9]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) + 0xfee0),
    );
    const dupName = await api('POST', '/users', l, { ...body(), displayName: fullWidth });
    expectProblem(dupName, 409, 'DUPLICATE_VALUE');
    expect(dupName.body.errors).toEqual([
      expect.objectContaining({ field: 'displayName', code: 'DUPLICATE' }),
    ]);
    const both = await api('POST', '/users', l, first);
    expect(both.body.errors.map((e: { field: string }) => e.field).sort()).toEqual([
      'displayName',
      'loginId',
    ]);
  });

  it('管理者の登録は再認証が必須：なければ 403 REAUTH_REQUIRED（担当者の登録には不要）', async () => {
    const { l } = await newAdmin();
    makeReauthStale();
    expectProblem(await api('POST', '/users', l, body({ role: 'admin' })), 403, 'REAUTH_REQUIRED');
    expect((await api('POST', '/users', l, body({ role: 'member' }))).status).toBe(201);
  });

  it('管理者を登録：登録コードを1度だけ返し（16文字）、DB には HMAC だけ。通知の元と監査ログ。コードは記録に残らない', async () => {
    const { u: admin, l } = await newAdmin();
    const r = await api('POST', '/users', l, body({ role: 'admin' }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const code = r.body.enrollmentCode as string;
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
    expect(r.headers['cache-control']).toBe('no-store');
    const ms = Date.parse(r.body.mfaEnrollCodeExpiresAt) - t.clock.now().getTime();
    expect(Math.abs(ms - 24 * 3_600_000)).toBeLessThan(5_000);

    const row = await userRow(r.body.id);
    expect(row.mfaEnrollCodeHash).not.toBeNull();
    expect(Buffer.from(row.mfaEnrollCodeHash ?? []).toString('utf8')).not.toContain(code);
    expect(row.mfaEnrollCodeIssuedById).toBe(admin.id);
    // 再取得では返らない（1度だけ）
    const again = await api('GET', `/users/${r.body.id}`, l);
    expect(again.body).not.toHaveProperty('enrollmentCode');
    expect(again.body.mfaEnrollCodeExpiresAt).not.toBeNull();

    expect((await auditOf(r.body.id, 'auth.mfa.enroll_code.issue')).length).toBe(1);
    const events = await auditOf(r.body.id, 'security.admin_event');
    expect(events.map((e) => e.detail)).toEqual([{ event: 'admin_created' }]);
    const all = await t.owner.auditLog.findMany({ where: { targetId: r.body.id } });
    expect(dump(all)).not.toContain(code);

    // 登録コードで第二要素を登録できる（初期パスワードとは別の経路で渡す）
    const lg = await login(t, {
      id: row.id,
      loginId: row.loginId,
      displayName: row.displayName,
      password: STRONG,
      role: 'admin',
    });
    const changed = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/password',
      sid: lg.sid,
      csrf: lg.csrf,
      body: { currentPassword: STRONG, newPassword: 'Changed-Passw0rd-77' },
    });
    expect(changed.body.state).toBe('mfa_enrollment_required');
    const enroll = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/mfa/enroll',
      sid: changed.sid ?? '',
      csrf: changed.body.csrfToken,
      body: { enrollmentCode: code },
    });
    expect(enroll.status).toBe(200);
  });
});

describe('#12 PATCH /users/{id}', () => {
  it('表示名の変更：version が +1 になり、updated_by・監査ログ（項目名だけ）。自分の表示名も変えられる', async () => {
    const { u: admin, l } = await newAdmin();
    const x = await createUser(t);
    const s = uniqueSuffix();
    const r = await api('PATCH', `/users/${x.id}`, l, { version: 1, displayName: `変更後-${s}` });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ displayName: `変更後-${s}`, version: 2 });
    expect((await userRow(x.id)).updatedById).toBe(admin.id);
    const [log] = await auditOf(x.id, 'user.update');
    expect(log?.detail).toEqual({ fields: ['displayName'] });
    expect(dump(log)).not.toContain(s); // 表示名の値は残さない
    const self = await api('PATCH', `/users/${admin.id}`, l, {
      version: 1,
      displayName: `自分-${s}`,
    });
    expect(self.status).toBe(200);
  });

  it('版番号の不一致は 409 VERSION_CONFLICT（最後に更新した人・日時・現在の内容つき）', async () => {
    const { u: admin, l } = await newAdmin();
    const x = await createUser(t);
    await api('PATCH', `/users/${x.id}`, l, { version: 1, displayName: `先に-${uniqueSuffix()}` });
    const r = await api('PATCH', `/users/${x.id}`, l, {
      version: 1,
      displayName: `後から-${uniqueSuffix()}`,
    });
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.detail).toContain(`${admin.displayName}さんが`);
    expect(r.body.conflict).toMatchObject({
      resource: 'user',
      id: x.id,
      deleted: false,
      currentVersion: 2,
      lastUpdatedBy: { id: admin.id, displayName: admin.displayName },
    });
    expect(r.body.conflict.lastUpdatedAt).toMatch(/\+09:00$/);
    expect(userSchema.parse(r.body.conflict.current).version).toBe(2);
  });

  it('表示名の重複は 409 DUPLICATE_VALUE。変更なし（同じ値）の要求は版を進めない', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t);
    const y = await createUser(t);
    expectProblem(
      await api('PATCH', `/users/${x.id}`, l, { version: 1, displayName: y.displayName }),
      409,
      'DUPLICATE_VALUE',
    );
    const same = await api('PATCH', `/users/${x.id}`, l, {
      version: 1,
      displayName: x.displayName,
      role: 'member',
    });
    expect(same.status).toBe(200);
    expect(same.body.version).toBe(1);
    const none = await api('PATCH', `/users/${x.id}`, l, { version: 1 });
    expect(none.body.version).toBe(1);
  });

  it('権限の変更は再認証が必須（403 REAUTH_REQUIRED）。変更すると対象のセッションをすべて削除し、第二要素を消す', async () => {
    const { u: admin, l } = await newAdmin();
    const x = await createUser(t, { role: 'admin', enrolled: true });
    const lx = await loginAdmin(t, x);
    expect(await t.owner.session.count({ where: { userId: x.id } })).toBe(1);
    makeReauthStale();
    expectProblem(
      await api('PATCH', `/users/${x.id}`, l, { version: 1, role: 'member' }),
      403,
      'REAUTH_REQUIRED',
    );
    await reauth(admin, l);
    const r = await api('PATCH', `/users/${x.id}`, l, { version: 1, role: 'member' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ role: 'member', mfaEnrolled: false, version: 2 });
    expect(r.body).not.toHaveProperty('enrollmentCode');
    expect(await t.owner.session.count({ where: { userId: x.id } })).toBe(0);
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: lx.sid }),
      401,
      'UNAUTHENTICATED',
    );
    const row = await userRow(x.id);
    expect(row).toMatchObject({
      totpSecretEnc: null,
      totpEnrolledAt: null,
      mfaEnrollCodeHash: null,
    });
    const [log] = await auditOf(x.id, 'user.update');
    expect(log?.detail).toEqual({ role: { from: 'admin', to: 'member' } });
  });

  it('管理者に変えると登録コードを1度だけ返し、第二要素の登録が必要になる。通知の元（admin_promoted）', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { role: 'member' });
    const lx = await login(t, x);
    const r = await api('PATCH', `/users/${x.id}`, l, { version: 1, role: 'admin' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.enrollmentCode).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
    expect(r.body.role).toBe('admin');
    expect(r.body.mfaEnrolled).toBe(false);
    expect(await t.owner.session.count({ where: { userId: x.id } })).toBe(0);
    expect(lx.sid).toBeDefined();
    const events = await auditOf(x.id, 'security.admin_event');
    expect(events.map((e) => e.detail)).toEqual([{ event: 'admin_promoted' }]);
    expect((await auditOf(x.id, 'auth.mfa.enroll_code.issue')).length).toBe(1);
    // 次のログインは第二要素の登録待ち
    const next = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/login',
      body: { loginId: x.loginId, password: x.password },
    });
    expect(next.body.state).toBe('mfa_enrollment_required');
    expect(dump(await t.owner.auditLog.findMany({ where: { targetId: x.id } }))).not.toContain(
      r.body.enrollmentCode,
    );
  });

  it('自分の権限は変えられない（403 SELF_OPERATION_NOT_ALLOWED）。権限の値が同じなら変更ではない', async () => {
    const { u, l } = await newAdmin();
    expectProblem(
      await api('PATCH', `/users/${u.id}`, l, { version: 1, role: 'member' }),
      403,
      'SELF_OPERATION_NOT_ALLOWED',
    );
    expect((await api('PATCH', `/users/${u.id}`, l, { version: 1, role: 'admin' })).status).toBe(
      200,
    );
  });

  it('匿名化済みは 409 USER_ANONYMIZED、存在しない・UUID でないは 404、権限の値の誤りは 400', async () => {
    const { u: admin, l } = await newAdmin();
    const x = await createUser(t, { isActive: false });
    await reauth(admin, l).catch(() => undefined);
    const anon = await api('POST', `/users/${x.id}/anonymize`, l, { version: 1 });
    expect(anon.status, JSON.stringify(anon.body)).toBe(200);
    expectProblem(
      await api('PATCH', `/users/${x.id}`, l, { version: anon.body.version, displayName: 'z' }),
      409,
      'USER_ANONYMIZED',
    );
    expectProblem(
      await api('PATCH', '/users/00000000-0000-4000-8000-000000000000', l, {
        version: 1,
        displayName: 'z',
      }),
      404,
      'NOT_FOUND',
    );
    expectProblem(await api('PATCH', '/users/xyz', l, { version: 1 }), 404, 'NOT_FOUND');
    const y = await createUser(t);
    expectProblem(
      await api('PATCH', `/users/${y.id}`, l, { version: 1, role: 'owner' }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await api('PATCH', `/users/${y.id}`, l, { displayName: 'z' }),
      400,
      'VALIDATION_FAILED',
    ); // version は必須
  });
});

describe('#13 deactivate・#14 activate', () => {
  it('無効化：対象のセッションをすべて削除し、ログインできなくなる。再有効化で戻る', async () => {
    const { u: admin, l } = await newAdmin();
    const x = await createUser(t);
    const lx = await login(t, x);
    const r = await api('POST', `/users/${x.id}/deactivate`, l, { version: 1 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ isActive: false, version: 2 });
    expect(await t.owner.session.count({ where: { userId: x.id } })).toBe(0);
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: lx.sid }),
      401,
      'UNAUTHENTICATED',
    );
    expectProblem(
      await call(t, {
        method: 'POST',
        url: '/api/v1/auth/login',
        body: { loginId: x.loginId, password: x.password },
      }),
      401,
      'LOGIN_FAILED',
    );
    expect((await userRow(x.id)).updatedById).toBe(admin.id);
    expect((await auditOf(x.id, 'user.deactivate')).length).toBe(1);

    const back = await api('POST', `/users/${x.id}/activate`, l, { version: 2 });
    expect(back.body).toMatchObject({ isActive: true, version: 3 });
    expect((await auditOf(x.id, 'user.activate')).length).toBe(1);
    expect((await login(t, x)).session.state).toBe('ok');
  });

  it('自分自身の無効化は 403 SELF_OPERATION_NOT_ALLOWED（管理者が0人になるのを防ぐ）', async () => {
    const { u, l } = await newAdmin();
    expectProblem(
      await api('POST', `/users/${u.id}/deactivate`, l, { version: 1 }),
      403,
      'SELF_OPERATION_NOT_ALLOWED',
    );
    expect((await userRow(u.id)).isActive).toBe(true);
  });

  it('版の不一致は 409 VERSION_CONFLICT。匿名化済みは 409 USER_ANONYMIZED。存在しなければ 404', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t);
    expectProblem(
      await api('POST', `/users/${x.id}/deactivate`, l, { version: 9 }),
      409,
      'VERSION_CONFLICT',
    );
    expectProblem(
      await api('POST', '/users/00000000-0000-4000-8000-000000000000/deactivate', l, {
        version: 1,
      }),
      404,
      'NOT_FOUND',
    );
    expectProblem(await api('POST', `/users/${x.id}/deactivate`, l, {}), 400, 'VALIDATION_FAILED');
    const y = await createUser(t, { isActive: false });
    await t.owner.user.update({ where: { id: y.id }, data: { anonymizedAt: new Date() } });
    expectProblem(
      await api('POST', `/users/${y.id}/activate`, l, { version: 1 }),
      409,
      'USER_ANONYMIZED',
    );
    expectProblem(
      await api('POST', `/users/${y.id}/deactivate`, l, { version: 1 }),
      409,
      'USER_ANONYMIZED',
    );
  });
});

describe('#15 POST /users/{id}/password-reset', () => {
  it('新しい初期パスワードを設定：mustChangePassword・72時間・対象のセッションを削除・ロックの解除', async () => {
    const { u: admin, l } = await newAdmin();
    const x = await createUser(t);
    const lx = await login(t, x);
    // x をロックしておく
    for (let i = 0; i < 5; i++)
      await call(t, {
        method: 'POST',
        url: '/api/v1/auth/login',
        body: { loginId: x.loginId, password: 'Wrong-Passw0rd-1' },
      });
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(x) } })).toBe(1);
    const r = await api('POST', `/users/${x.id}/password-reset`, l, {
      version: 1,
      initialPassword: STRONG,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ mustChangePassword: true, version: 2 });
    expect(JSON.stringify(r.body)).not.toContain(STRONG);
    const ms = Date.parse(r.body.initialPasswordExpiresAt) - t.clock.now().getTime();
    expect(Math.abs(ms - 72 * 3_600_000)).toBeLessThan(5_000);
    expect(await t.owner.session.count({ where: { userId: x.id } })).toBe(0);
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: lx.sid }),
      401,
      'UNAUTHENTICATED',
    );
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(x) } })).toBe(0);
    // 旧パスワードは使えず、新しい初期パスワードで入れる（パスワード変更待ち）
    expect(
      (
        await call(t, {
          method: 'POST',
          url: '/api/v1/auth/login',
          body: { loginId: x.loginId, password: x.password },
        })
      ).status,
    ).toBe(401);
    const again = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/login',
      body: { loginId: x.loginId, password: STRONG },
    });
    expect(again.body.state).toBe('password_change_required');
    const [log] = await auditOf(x.id, 'auth.password.reset');
    expect(log).toMatchObject({ result: 'success', actorUserId: admin.id });
    expect(dump(log)).not.toContain(STRONG);
    expect(await auditOf(x.id, 'security.admin_event')).toHaveLength(0); // 担当者なら通知しない
  });

  it('対象が管理者なら通知の元（admin_password_reset）を記録する', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { role: 'admin', enrolled: true });
    expect(
      (
        await api('POST', `/users/${x.id}/password-reset`, l, {
          version: 1,
          initialPassword: STRONG,
        })
      ).status,
    ).toBe(200);
    expect((await auditOf(x.id, 'security.admin_event')).map((e) => e.detail)).toEqual([
      { event: 'admin_password_reset' },
    ]);
  });

  it('再認証が必須（403 REAUTH_REQUIRED）。自分自身は 403 SELF_OPERATION_NOT_ALLOWED', async () => {
    const { u, l } = await newAdmin();
    const x = await createUser(t);
    expectProblem(
      await api('POST', `/users/${u.id}/password-reset`, l, {
        version: 1,
        initialPassword: STRONG,
      }),
      403,
      'SELF_OPERATION_NOT_ALLOWED',
    );
    makeReauthStale();
    expectProblem(
      await api('POST', `/users/${x.id}/password-reset`, l, {
        version: 1,
        initialPassword: STRONG,
      }),
      403,
      'REAUTH_REQUIRED',
    );
    expect((await userRow(x.id)).version).toBe(1);
  });

  it('パスワードの規則違反は 400（PASSWORD_*）。版の不一致は 409、匿名化済みは 409、存在しなければ 404', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t);
    const weak = await api('POST', `/users/${x.id}/password-reset`, l, {
      version: 1,
      initialPassword: 'password1234',
    });
    expectProblem(weak, 400, 'VALIDATION_FAILED');
    expect(weak.body.errors[0]).toMatchObject({
      field: 'initialPassword',
      code: 'PASSWORD_TOO_COMMON',
    });
    expectProblem(
      await api('POST', `/users/${x.id}/password-reset`, l, {
        version: 7,
        initialPassword: STRONG,
      }),
      409,
      'VERSION_CONFLICT',
    );
    expectProblem(
      await api('POST', '/users/00000000-0000-4000-8000-000000000000/password-reset', l, {
        version: 1,
        initialPassword: STRONG,
      }),
      404,
      'NOT_FOUND',
    );
    const y = await createUser(t, { isActive: false });
    await t.owner.user.update({ where: { id: y.id }, data: { anonymizedAt: new Date() } });
    expectProblem(
      await api('POST', `/users/${y.id}/password-reset`, l, {
        version: 1,
        initialPassword: STRONG,
      }),
      409,
      'USER_ANONYMIZED',
    );
  });
});

describe('#16 POST /users/{id}/mfa-reset', () => {
  it('管理者の第二要素を初期化：セッション削除・新しい登録コードを1度だけ返す・通知の元。次回ログインで登録し直せる', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { role: 'admin', enrolled: true });
    const lx = await loginAdmin(t, x);
    const r = await api('POST', `/users/${x.id}/mfa-reset`, l, { version: 1 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ mfaEnrolled: false, version: 2 });
    const code = r.body.enrollmentCode as string;
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
    expect(await t.owner.session.count({ where: { userId: x.id } })).toBe(0);
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: lx.sid }),
      401,
      'UNAUTHENTICATED',
    );
    const row = await userRow(x.id);
    expect(row).toMatchObject({ totpSecretEnc: null, totpEnrolledAt: null, totpLastStep: null });
    expect(row.mfaEnrollCodeHash).not.toBeNull();
    expect((await auditOf(x.id, 'auth.mfa.reset')).length).toBe(1);
    expect((await auditOf(x.id, 'auth.mfa.enroll_code.issue')).length).toBe(1);
    expect((await auditOf(x.id, 'security.admin_event')).map((e) => e.detail)).toEqual([
      { event: 'mfa_reset' },
    ]);
    expect(dump(await t.owner.auditLog.findMany({ where: { targetId: x.id } }))).not.toContain(
      code,
    );

    // 登録し直し：パスワードでログイン → 登録コード → 秘密の発行
    const again = await login(t, x);
    expect(again.session.state).toBe('mfa_enrollment_required');
    const e = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/mfa/enroll',
      sid: again.sid,
      csrf: again.csrf,
      body: { enrollmentCode: code },
    });
    expect(e.status).toBe(200);
  });

  it('担当者・閲覧者が対象のときは登録コードを発行しない。第二要素が未登録でも成功する（冪等）', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { role: 'member' });
    const r = await api('POST', `/users/${x.id}/mfa-reset`, l, { version: 1 });
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty('enrollmentCode');
    expect((await userRow(x.id)).mfaEnrollCodeHash).toBeNull();
    expect(await auditOf(x.id, 'security.admin_event')).toHaveLength(0);
    const again = await api('POST', `/users/${x.id}/mfa-reset`, l, { version: 2 });
    expect(again.status).toBe(200);
  });

  it('自分自身は 403 SELF_OPERATION_NOT_ALLOWED。再認証が必須（403 REAUTH_REQUIRED）。版の不一致は 409', async () => {
    const { u, l } = await newAdmin();
    const x = await createUser(t, { role: 'admin', enrolled: true });
    expectProblem(
      await api('POST', `/users/${u.id}/mfa-reset`, l, { version: 1 }),
      403,
      'SELF_OPERATION_NOT_ALLOWED',
    );
    expectProblem(
      await api('POST', `/users/${x.id}/mfa-reset`, l, { version: 5 }),
      409,
      'VERSION_CONFLICT',
    );
    makeReauthStale();
    expectProblem(
      await api('POST', `/users/${x.id}/mfa-reset`, l, { version: 1 }),
      403,
      'REAUTH_REQUIRED',
    );
    expect((await userRow(x.id)).totpEnrolledAt).not.toBeNull();
  });
});

describe('#17 POST /users/{id}/anonymize', () => {
  it('有効な利用者は 409 USER_ACTIVE（先に無効化が必要）', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t);
    expectProblem(
      await api('POST', `/users/${x.id}/anonymize`, l, { version: 1 }),
      409,
      'USER_ACTIVE',
    );
  });

  it('無効化済みを匿名化：表示名・ログイン ID を置き換え、認証情報を消す。元に戻せず、再度は 409 USER_ANONYMIZED', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { role: 'admin', enrolled: true, isActive: false });
    const y = await createUser(t, { isActive: false });
    const r = await api('POST', `/users/${x.id}/anonymize`, l, { version: 1 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.displayName).toMatch(/^匿名化済み-\d{4}$/);
    expect(r.body.loginId).toBe(`anon-${x.id.replaceAll('-', '').slice(0, 12)}`);
    expect(r.body).toMatchObject({ isActive: false, mfaEnrolled: false, version: 2 });
    expect(r.body.anonymizedAt).toMatch(/\+09:00$/);
    const row = await userRow(x.id);
    expect(row.passwordHash).not.toMatch(/^\$argon2/);
    expect(row).toMatchObject({
      totpSecretEnc: null,
      totpEnrolledAt: null,
      mfaEnrollCodeHash: null,
      mustChangePassword: false,
    });
    expect(await t.owner.session.count({ where: { userId: x.id } })).toBe(0);
    // 元の ID ではログインできない
    expectProblem(
      await call(t, {
        method: 'POST',
        url: '/api/v1/auth/login',
        body: { loginId: x.loginId, password: x.password },
      }),
      401,
      'LOGIN_FAILED',
    );
    expectProblem(
      await api('POST', `/users/${x.id}/anonymize`, l, { version: 2 }),
      409,
      'USER_ANONYMIZED',
    );
    // 連番で別の名前になる
    const r2 = await api('POST', `/users/${y.id}/anonymize`, l, { version: 1 });
    expect(r2.body.displayName).toMatch(/^匿名化済み-\d{4}$/);
    expect(r2.body.displayName).not.toBe(r.body.displayName);
    expect((await auditOf(x.id, 'user.anonymize')).length).toBe(1);
    // 通常の登録では、匿名化済みの接頭辞は使えない
    const dup = await api('POST', '/users', l, {
      loginId: `new-${uniqueSuffix()}`,
      displayName: r.body.displayName,
      role: 'member',
      initialPassword: STRONG,
    });
    expectProblem(dup, 400, 'VALIDATION_FAILED');
  });

  it('再認証が必須（403 REAUTH_REQUIRED）。版の不一致は 409', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { isActive: false });
    expectProblem(
      await api('POST', `/users/${x.id}/anonymize`, l, { version: 9 }),
      409,
      'VERSION_CONFLICT',
    );
    makeReauthStale();
    expectProblem(
      await api('POST', `/users/${x.id}/anonymize`, l, { version: 1 }),
      403,
      'REAUTH_REQUIRED',
    );
    expect((await userRow(x.id)).anonymizedAt).toBeNull();
  });
});

describe('#18 GET /users/directory', () => {
  async function project(memberIds: string[]) {
    const category = await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } });
    const p = await t.owner.project.create({
      data: { name: `試験プロジェクト-${uniqueSuffix()}`, categoryId: category.id },
    });
    for (const userId of memberIds)
      await t.owner.projectMember.create({ data: { projectId: p.id, userId } });
    return p;
  }

  it('管理者は全員（無効な利用者も含む）。表示名順。{ id, displayName, isActive } だけを返す', async () => {
    const { l } = await newAdmin();
    const x = await createUser(t, { isActive: false });
    const r = await api('GET', '/users/directory', l);
    expect(r.status).toBe(200);
    const items = r.body.items as { id: string; displayName: string; isActive: boolean }[];
    expect(items.find((i) => i.id === x.id)).toEqual({
      id: x.id,
      displayName: x.displayName,
      isActive: false,
    });
    for (const i of items) expect(Object.keys(i).sort()).toEqual(['displayName', 'id', 'isActive']);
    const collator = new Intl.Collator('ja');
    const names = items.map((i) => i.displayName);
    expect(names).toEqual([...names].sort((a, b) => collator.compare(a, b)));
  });

  it.each(['member', 'viewer'] as const)(
    '%s は、自分がメンバーのプロジェクトの共通のメンバーと自分だけ',
    async (role) => {
      const me = await createUser(t, { role });
      const mate = await createUser(t, { role: 'member' });
      const inactiveMate = await createUser(t, { role: 'member', isActive: false });
      const stranger = await createUser(t, { role: 'member' });
      const otherProjectOnly = await createUser(t, { role: 'member' });
      await project([me.id, mate.id, inactiveMate.id]);
      await project([stranger.id, otherProjectOnly.id]);
      const l = await login(t, me);
      const r = await api('GET', '/users/directory', l);
      expect(r.status).toBe(200);
      const ids = (r.body.items as { id: string }[]).map((i) => i.id);
      expect(ids.sort()).toEqual([me.id, mate.id, inactiveMate.id].sort());
      expect(ids).not.toContain(stranger.id);
      expect(r.body.items.find((i: { id: string }) => i.id === inactiveMate.id).isActive).toBe(
        false,
      );
    },
  );

  it('どのプロジェクトにも入っていない担当者は、自分だけ。メンバーから外された（論理削除）人は含まない', async () => {
    const me = await createUser(t, { role: 'member' });
    const removed = await createUser(t, { role: 'member' });
    const p = await project([me.id, removed.id]);
    await t.owner.projectMember.update({
      where: { projectId_userId: { projectId: p.id, userId: removed.id } },
      data: { deletedAt: new Date() },
    });
    const l = await login(t, me);
    expect(
      (await api('GET', '/users/directory', l)).body.items.map((i: { id: string }) => i.id),
    ).toEqual([me.id]);
    const lonely = await createUser(t, { role: 'viewer' });
    const ll = await login(t, lonely);
    expect((await api('GET', '/users/directory', ll)).body.items).toEqual([
      expect.objectContaining({ id: lonely.id }),
    ]);
  });

  it('未ログインは 401。パスワード変更待ちは 403 PASSWORD_CHANGE_REQUIRED', async () => {
    expectProblem(await call(t, { method: 'GET', url: `${U}/directory` }), 401, 'UNAUTHENTICATED');
    const u = await createUser(t, { mustChangePassword: true });
    const l = await login(t, u);
    expectProblem(await api('GET', '/users/directory', l), 403, 'PASSWORD_CHANGE_REQUIRED');
  });
});

describe('初期の管理者が使うパスワードの規則', () => {
  it('既定のテスト用パスワードは規則を満たす（試験の前提の確認）', async () => {
    const { l } = await newAdmin();
    const r = await api('POST', '/users', l, {
      loginId: `ok-${uniqueSuffix()}`,
      displayName: `ok-${uniqueSuffix()}`,
      role: 'member',
      initialPassword: DEFAULT_PASSWORD,
    });
    expect(r.status).toBe(201);
  });
});
