/**
 * パスワード変更・第二要素（TOTP）の確認と登録・再認証（API 4.1 #4〜#7・#64）の結合試験。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessionSchema } from '@app/shared';
import { asBytes, base32Encode, decryptTotpSecret } from '../auth/crypto.js';
import { generateStrongEnrollmentCode, hashEnrollmentCodeSha256 } from '../auth/enroll-code.js';
import { totpCodeForStep, stepAt } from '../auth/totp.js';
import {
  advance,
  call,
  createTestApp,
  createUser,
  dump,
  login,
  loginAdmin,
  loginKeyOf,
  totpAt,
  type LoggedIn,
  type Reply,
  type TestApp,
  type TestUser,
} from '../test-support/db-app.js';

const BREACHED = 'Breached-Passw0rd-1';
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ pwned: (p) => Promise.resolve(p === BREACHED) });
});
afterAll(async () => {
  await t.close();
});

const A = '/api/v1/auth';
const ENROLL_CODE = 'ABCD2345EFGH6789';

function expectProblem(r: Reply, status: number, code: string) {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  expect(r.headers['content-type']).toContain('application/problem+json');
  expect(r.body.code).toBe(code);
}

const post = (
  path: string,
  l: LoggedIn | { sid: string; csrf: string },
  body?: unknown,
  extra: object = {},
) =>
  call(t, {
    method: 'POST',
    url: `${A}${path}`,
    sid: l.sid,
    csrf: l.csrf,
    ...(body === undefined ? {} : { body }),
    ...extra,
  });

const keyOf = (u: TestUser) => loginKeyOf(t.config.auth.loginKeyHmacKey, u.loginId);

async function storedSecret(u: TestUser): Promise<Buffer> {
  const row = await t.owner.user.findUniqueOrThrow({
    where: { id: u.id },
    select: { totpSecretEnc: true },
  });
  if (row.totpSecretEnc === null) throw new Error('秘密が保存されていません');
  return decryptTotpSecret(Buffer.from(row.totpSecretEnc), u.id, {
    keys: t.config.auth.totpKeys,
    currentKeyId: t.config.auth.totpKeyId,
  });
}

describe('#4 POST /auth/password', () => {
  const NEW = 'Brand-New-Passw0rd-7';

  it('初回の変更：新しいセッションを発行し、他のセッションを削除し、旧パスワードは使えなくなる', async () => {
    const u = await createUser(t, { mustChangePassword: true });
    const first = await login(t, u);
    const other = await login(t, u); // 別の端末
    expect(first.session.state).toBe('password_change_required');
    const r = await post('/password', other, { currentPassword: u.password, newPassword: NEW });
    expect(r.status).toBe(200);
    expect(sessionSchema.parse(r.body)).toMatchObject({ state: 'ok', user: { id: u.id } });
    expect(r.sid).toBeDefined();
    expect(r.sid).not.toBe(other.sid);
    // 同じ利用者の他のセッション（古い ID を含む）はすべて削除
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(1);
    expect((await call(t, { method: 'GET', url: `${A}/session`, sid: first.sid })).status).toBe(
      401,
    );
    expect((await call(t, { method: 'GET', url: `${A}/session`, sid: other.sid })).status).toBe(
      401,
    );
    expect((await call(t, { method: 'GET', url: `${A}/session`, sid: r.sid ?? '' })).status).toBe(
      200,
    );

    const row = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row).toMatchObject({ mustChangePassword: false, initialPasswordExpiresAt: null });
    expect(row.passwordChangedAt).not.toBeNull();
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.passwordHash).not.toContain(NEW);
    // 旧パスワードは拒否、新パスワードで入れる
    const oldTry = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: u.password },
    });
    expectProblem(oldTry, 401, 'LOGIN_FAILED');
    const newTry = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: NEW },
    });
    expect(newTry.status).toBe(200);
    expect(newTry.body.state).toBe('ok');
  });

  it('任意の変更（状態 ok）もできる。監査ログ auth.password.change（成功）', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    const r = await post('/password', l, { currentPassword: u.password, newPassword: NEW });
    expect(r.status).toBe(200);
    const log = await t.owner.auditLog.findFirstOrThrow({
      where: { actorUserId: u.id, action: 'auth.password.change' },
    });
    expect(log.result).toBe('success');
    expect(dump(log)).not.toContain(NEW);
    expect(dump(log)).not.toContain(u.password);
  });

  it('現在のパスワードが違えば 400 CURRENT_PASSWORD_INCORRECT（失敗回数に数える）。5回でロックしセッションを削除', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    for (let i = 0; i < 4; i++) {
      const r = await post('/password', l, {
        currentPassword: 'Wrong-Passw0rd-1',
        newPassword: NEW,
      });
      expectProblem(r, 400, 'CURRENT_PASSWORD_INCORRECT');
    }
    expect(
      (await t.owner.loginThrottle.findUniqueOrThrow({ where: { loginKey: keyOf(u) } }))
        .failedCount,
    ).toBe(4);
    const fifth = await post('/password', l, {
      currentPassword: 'Wrong-Passw0rd-1',
      newPassword: NEW,
    });
    expectProblem(fifth, 401, 'ACCOUNT_LOCKED');
    expect(fifth.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(fifth.setCookie).toMatch(/Max-Age=0/);
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
    // ログインもできない（ロック中）
    const again = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: u.password },
    });
    expectProblem(again, 401, 'ACCOUNT_LOCKED');
    const log = await t.owner.auditLog.findMany({
      where: { actorUserId: u.id, action: 'auth.password.change', result: 'failure' },
    });
    expect(log).toHaveLength(5);
    expect(log[0]?.reasonCode).toBe('bad_current_password');
  });

  it('ロック中は、現在のパスワードが正しくても変更できない（ACCOUNT_LOCKED）', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    for (let i = 0; i < 5; i++)
      await call(t, {
        method: 'POST',
        url: `${A}/login`,
        body: { loginId: u.loginId, password: 'Wrong-Passw0rd-1' },
      });
    // ログイン済みのセッションでも、ロック中は資格の検証（現在のパスワードの照合）を受け付けない
    const before = (await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash;
    expectProblem(
      await post('/password', l, { currentPassword: u.password, newPassword: NEW }),
      401,
      'ACCOUNT_LOCKED',
    );
    expect((await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash).toBe(
      before,
    );
  });

  it.each<[string, string, string[]]>([
    ['11文字（境界）', 'Abcdefgh1jk', ['PASSWORD_TOO_SHORT']],
    ['英字だけ', 'Abcdefghijklmn', ['PASSWORD_NEEDS_LETTER_AND_DIGIT']],
    ['数字だけ', '123456789012345', ['PASSWORD_NEEDS_LETTER_AND_DIGIT']],
    ['129文字（境界）', `A1${'x'.repeat(127)}`, ['PASSWORD_TOO_LONG']],
    ['よく使われる', 'password1234', ['PASSWORD_TOO_COMMON']],
    ['漏えい済み（照会）', BREACHED, ['PASSWORD_BREACHED']],
    [
      'かなと数字（ASCII の英字がない）',
      'あいうえおかきくけこさし1',
      ['PASSWORD_NEEDS_LETTER_AND_DIGIT'],
    ],
  ])(
    '新しいパスワードの規則：%s は 400 VALIDATION_FAILED（%j）',
    async (_name, newPassword, codes) => {
      const u = await createUser(t, { mustChangePassword: true });
      const l = await login(t, u);
      const r = await post('/password', l, { currentPassword: u.password, newPassword });
      expectProblem(r, 400, 'VALIDATION_FAILED');
      expect(r.body.errors.map((e: { code: string }) => e.code)).toEqual(codes);
      expect(r.body.errors[0].field).toBe('newPassword');
      expect(r.body.errors[0].message).not.toBe('');
      // 変更されていない
      expect(
        (await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).mustChangePassword,
      ).toBe(true);
      expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(1);
    },
  );

  it('12文字・128文字（境界）は通る。全角の英数字は NFKC で半角として数える', async () => {
    for (const pw of ['Abcdefgh1jkl', `A1${'x'.repeat(126)}`, 'Ｆｕｌｌ－ｗｉｄｔｈ２０２６ｚ']) {
      const u = await createUser(t);
      const l = await login(t, u);
      const r = await post('/password', l, { currentPassword: u.password, newPassword: pw });
      expect(r.status, pw).toBe(200);
    }
  });

  it('現在のパスワードと同じ（初期パスワードのまま）は拒否', async () => {
    const u = await createUser(t, { mustChangePassword: true });
    const l = await login(t, u);
    const same = await post('/password', l, {
      currentPassword: u.password,
      newPassword: u.password,
    });
    expectProblem(same, 400, 'VALIDATION_FAILED');
    expect(same.body.errors.map((e: { code: string }) => e.code)).toEqual([
      'PASSWORD_SAME_AS_CURRENT',
    ]);
  });

  it('ログイン ID と全く同じ12文字以上のパスワードは PASSWORD_SAME_AS_LOGIN_ID', async () => {
    const u = await createUser(t);
    // ログイン ID を12文字以上・英字と数字を含む形に変える（準備）
    const loginId = `longlogin-${u.loginId.replace(/^t-/, '')}`.slice(0, 40);
    await t.owner.user.update({ where: { id: u.id }, data: { loginId } });
    const l = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId, password: u.password },
    });
    const r = await post(
      '/password',
      { sid: l.sid ?? '', csrf: l.body.csrfToken },
      { currentPassword: u.password, newPassword: loginId.toUpperCase() },
    );
    expect(r.body.errors.map((e: { code: string }) => e.code)).toContain(
      'PASSWORD_SAME_AS_LOGIN_ID',
    );
  });

  it('入力の検査：未入力・型違い・未知のキーは 400 VALIDATION_FAILED', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    const r = await post('/password', l, { currentPassword: '', extra: 1 });
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(r.body.errors.map((e: { code: string }) => e.code).sort()).toEqual([
      'REQUIRED',
      'REQUIRED',
      'UNKNOWN_FIELD',
    ]);
  });

  it('CSRF トークンがなければ 403、未ログインなら 401', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    expectProblem(
      await call(t, {
        method: 'POST',
        url: `${A}/password`,
        sid: l.sid,
        body: { currentPassword: u.password, newPassword: NEW },
      }),
      403,
      'CSRF_TOKEN_INVALID',
    );
    expectProblem(
      await call(t, {
        method: 'POST',
        url: `${A}/password`,
        body: { currentPassword: 'x', newPassword: 'y' },
      }),
      401,
      'UNAUTHENTICATED',
    );
  });

  it('登録済みの管理者：第二要素の確認 → パスワード変更の順。確認前の変更は 403 MFA_VERIFICATION_REQUIRED', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true, mustChangePassword: true });
    const l = await login(t, u);
    expect(l.session.state).toBe('mfa_verification_required');
    expectProblem(
      await post('/password', l, { currentPassword: u.password, newPassword: NEW }),
      403,
      'MFA_VERIFICATION_REQUIRED',
    );
    const v = await post('/mfa/verify', l, { code: totpAt(t, u.totpSecret as Buffer) });
    expect(v.body.state).toBe('password_change_required');
    const changed = await post(
      '/password',
      { sid: v.sid ?? '', csrf: v.body.csrfToken },
      { currentPassword: u.password, newPassword: NEW },
    );
    expect(changed.status).toBe(200);
    expect(changed.body.state).toBe('ok'); // 確認の状態（mfa_verified_at）を引き継ぐ
  });

  it('未登録の管理者：パスワード変更の後に第二要素の登録。それまで他の API は 403', async () => {
    const u = await createUser(t, {
      role: 'admin',
      mustChangePassword: true,
      enrollCode: { code: ENROLL_CODE },
    });
    const l = await login(t, u);
    expect(l.session.state).toBe('password_change_required');
    expectProblem(
      await post('/mfa/enroll', l, { enrollmentCode: ENROLL_CODE }),
      403,
      'PASSWORD_CHANGE_REQUIRED',
    );
    const changed = await post('/password', l, { currentPassword: u.password, newPassword: NEW });
    expect(changed.body.state).toBe('mfa_enrollment_required');
    const next = { sid: changed.sid ?? '', csrf: changed.body.csrfToken as string };
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/users', sid: next.sid }),
      403,
      'MFA_ENROLLMENT_REQUIRED',
    );
    // 管理者のパスワード変更では失敗回数を消さない（第二要素の成功まで）
    await t.owner.loginThrottle.deleteMany({ where: { loginKey: keyOf(u) } });
  });
});

describe('#5 POST /auth/mfa/verify', () => {
  it('正しいコードで 200：新しいセッション ID・状態 ok・mfa_verified_at と reauth_at を記録', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    const code = totpAt(t, u.totpSecret as Buffer);
    const r = await post('/mfa/verify', l, { code });
    expect(r.status).toBe(200);
    expect(sessionSchema.parse(r.body).state).toBe('ok');
    expect(r.sid).toBeDefined();
    expect(r.sid).not.toBe(l.sid);
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(1);
    const s = await t.owner.session.findFirstOrThrow({ where: { userId: u.id } });
    expect(s.mfaVerifiedAt).not.toBeNull();
    expect(s.reauthAt).not.toBeNull();
    const row = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.totpLastStep).toBe(BigInt(stepAt(t.clock.now().getTime())));
    expect(
      (
        await t.owner.auditLog.findFirstOrThrow({
          where: { actorUserId: u.id, action: 'auth.mfa.verify' },
        })
      ).result,
    ).toBe('success');
    // 確認の前は使えなかった API が使える
    expect((await call(t, { method: 'GET', url: '/api/v1/users', sid: r.sid ?? '' })).status).toBe(
      200,
    );
  });

  it('確認の前は他の API が 403 MFA_VERIFICATION_REQUIRED（GET /auth/session・ログアウトは可）', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/users', sid: l.sid }),
      403,
      'MFA_VERIFICATION_REQUIRED',
    );
    expect((await call(t, { method: 'GET', url: `${A}/session`, sid: l.sid })).status).toBe(200);
  });

  it('前後1区間（±30秒）は受理し、2区間ずれは MFA_CODE_INVALID', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const secret = u.totpSecret as Buffer;
    for (const offset of [-1, 1]) {
      advance(t, 30_000 * 3); // 前のコードの区間より後ろへ
      const l = await login(t, u);
      expect(
        (await post('/mfa/verify', l, { code: totpAt(t, secret, offset) })).status,
        `offset ${offset}`,
      ).toBe(200);
    }
    advance(t, 30_000 * 5);
    const l = await login(t, u);
    expectProblem(
      await post('/mfa/verify', l, { code: totpAt(t, secret, -2) }),
      401,
      'MFA_CODE_INVALID',
    );
    expectProblem(
      await post('/mfa/verify', l, { code: totpAt(t, secret, 2) }),
      401,
      'MFA_CODE_INVALID',
    );
  });

  it('同じ区間のコードの再利用は拒否（別のセッションでも）。失敗回数に数える', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const code = totpAt(t, u.totpSecret as Buffer);
    const l1 = await login(t, u);
    expect((await post('/mfa/verify', l1, { code })).status).toBe(200);
    const l2 = await login(t, u);
    const reuse = await post('/mfa/verify', l2, { code });
    expectProblem(reuse, 401, 'MFA_CODE_INVALID');
    // 古い区間のコード（受理済みより前）も拒否
    expectProblem(
      await post('/mfa/verify', l2, { code: totpAt(t, u.totpSecret as Buffer, -1) }),
      401,
      'MFA_CODE_INVALID',
    );
    const log = await t.owner.auditLog.findMany({
      where: { actorUserId: u.id, action: 'auth.mfa.verify', result: 'failure' },
      orderBy: { id: 'asc' },
    });
    expect(log.map((l) => l.reasonCode)).toEqual(['mfa_reused', 'mfa_reused']);
    expect(
      (await t.owner.loginThrottle.findUniqueOrThrow({ where: { loginKey: keyOf(u) } }))
        .failedCount,
    ).toBeGreaterThanOrEqual(2);
  });

  it('同時の二重送信（同じコード）は、ちょうど1つだけ成功する', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const code = totpAt(t, u.totpSecret as Buffer);
    const [l1, l2] = [await login(t, u), await login(t, u)];
    const [a, b] = await Promise.all([
      post('/mfa/verify', l1, { code }),
      post('/mfa/verify', l2, { code }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 401]);
  });

  it('誤りは失敗回数に数え、5回目でロックしてこのセッションを削除する。以降は正しいコードでも ACCOUNT_LOCKED', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    for (let i = 0; i < 4; i++)
      expectProblem(await post('/mfa/verify', l, { code: '000000' }), 401, 'MFA_CODE_INVALID');
    const fifth = await post('/mfa/verify', l, { code: '000000' });
    expectProblem(fifth, 401, 'ACCOUNT_LOCKED');
    expect(fifth.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
    const l2 = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: u.password },
    });
    expectProblem(l2, 401, 'ACCOUNT_LOCKED');
  });

  it('パスワードの誤りと第二要素の誤りは同じ失敗回数（行）に数える（NFR-008）', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: 'Wrong-Passw0rd-1' },
    });
    await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: 'Wrong-Passw0rd-1' },
    });
    const l = await login(t, u);
    expect(
      (await t.owner.loginThrottle.findUniqueOrThrow({ where: { loginKey: keyOf(u) } }))
        .failedCount,
    ).toBe(2);
    for (let i = 0; i < 2; i++) await post('/mfa/verify', l, { code: '000000' });
    expect(
      (await t.owner.loginThrottle.findUniqueOrThrow({ where: { loginKey: keyOf(u) } }))
        .failedCount,
    ).toBe(4);
    expectProblem(await post('/mfa/verify', l, { code: '000000' }), 401, 'ACCOUNT_LOCKED');
  });

  it('ログインのたびの失敗回数のリセットで、コードの総当たりを回避できない（管理者は第二要素の成功まで消さない）', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    for (let round = 0; round < 3; round++) {
      const l = await login(t, u);
      for (let i = 0; i < 2; i++) await post('/mfa/verify', l, { code: '000000' });
    }
    const row = await t.owner.loginThrottle.findUniqueOrThrow({ where: { loginKey: keyOf(u) } });
    expect(row.failedCount + (row.lockedUntil === null ? 0 : 5)).toBeGreaterThanOrEqual(5); // 6回の誤り → ロックされている
    expect(row.lockedUntil).not.toBeNull();
  });

  it('成功したら失敗回数を消す', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    await post('/mfa/verify', l, { code: '000000' });
    expect((await post('/mfa/verify', l, { code: totpAt(t, u.totpSecret as Buffer) })).status).toBe(
      200,
    );
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(u) } })).toBe(0);
  });

  it('担当者・閲覧者が呼ぶと 403 FORBIDDEN。入力の形式違いは 400', async () => {
    const m = await createUser(t, { role: 'member' });
    const lm = await login(t, m);
    expectProblem(await post('/mfa/verify', lm, { code: '123456' }), 403, 'FORBIDDEN');
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    for (const code of ['12345', '1234567', 'abcdef', '', 123456]) {
      const r = await post('/mfa/verify', l, { code });
      expectProblem(r, 400, 'VALIDATION_FAILED');
    }
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(u) } })).toBe(0); // 形式違いは数えない
  });

  it('確認済みの管理者（状態 ok）が呼ぶと 403 FORBIDDEN。CSRF トークンがなければ 403 CSRF_TOKEN_INVALID', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await loginAdmin(t, u);
    expectProblem(await post('/mfa/verify', l, { code: '123456' }), 403, 'FORBIDDEN');
    const u2 = await createUser(t, { role: 'admin', enrolled: true });
    const l2 = await login(t, u2);
    expectProblem(
      await call(t, {
        method: 'POST',
        url: `${A}/mfa/verify`,
        sid: l2.sid,
        body: { code: '123456' },
      }),
      403,
      'CSRF_TOKEN_INVALID',
    );
  });
});

describe('#6 POST /auth/mfa/enroll と #7 /auth/mfa/enroll/confirm（登録コード。SEC-001）', () => {
  async function pendingAdmin(code = ENROLL_CODE) {
    const u = await createUser(t, { role: 'admin', enrollCode: { code } });
    return { u, l: await login(t, u) };
  }

  it('登録コードの確認 → 秘密の発行 → コードの入力で登録が完了し、登録コードは使えなくなる（一回限り）', async () => {
    const { u, l } = await pendingAdmin();
    expect(l.session.state).toBe('mfa_enrollment_required');
    // 前後の空白・ハイフン・小文字は無視する
    const e = await post('/mfa/enroll', l, { enrollmentCode: ' abcd-2345-efgh-6789 ' });
    expect(e.status).toBe(200);
    expect(Object.keys(e.body).sort()).toEqual(['accountName', 'issuer', 'otpauthUri', 'secret']);
    expect(e.body).toMatchObject({ issuer: '工程管理システム', accountName: u.loginId });
    expect(e.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = new URL(e.body.otpauthUri);
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.searchParams.get('secret')).toBe(e.body.secret);
    expect(uri.searchParams.get('algorithm')).toBe('SHA1');
    expect(e.headers['cache-control']).toBe('no-store');

    // 秘密は暗号化して保存（平文を含まない）。登録の途中は totp_enrolled_at が NULL
    const row = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    const secret = await storedSecret(u);
    expect(base32Encode(secret)).toBe(e.body.secret);
    expect(row.totpEnrolledAt).toBeNull();
    expect(Buffer.from(row.totpSecretEnc ?? []).includes(secret)).toBe(false);
    expect(row.totpSecretEnc?.[0]).toBe(1);
    expect(row.mfaEnrollCodeHash).not.toBeNull(); // 確認の成功で消す

    // 確認：誤り→失敗回数、正しい→登録完了
    expectProblem(
      await post('/mfa/enroll/confirm', l, { code: '000000' }),
      401,
      'MFA_CODE_INVALID',
    );
    const c = await post('/mfa/enroll/confirm', l, {
      code: totpCodeForStep(secret, stepAt(t.clock.now().getTime())),
    });
    expect(c.status).toBe(200);
    expect(sessionSchema.parse(c.body).state).toBe('ok');
    expect(c.sid).not.toBe(l.sid);
    const done = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(done.totpEnrolledAt).not.toBeNull();
    expect(done.mfaEnrollCodeHash).toBeNull();
    expect(done.mfaEnrollCodeExpiresAt).toBeNull();
    expect(done.totpLastStep).not.toBeNull();
    const s = await t.owner.session.findFirstOrThrow({ where: { userId: u.id } });
    expect(s.mfaVerifiedAt).not.toBeNull();
    expect(s.reauthAt).not.toBeNull();
    // 他の管理者への通知の元
    const events = await t.owner.auditLog.findMany({
      where: { targetId: u.id, action: 'security.admin_event' },
    });
    expect(events.map((x) => x.detail)).toEqual([{ event: 'mfa_enrolled' }]);
    expect(
      (
        await t.owner.auditLog.findFirstOrThrow({
          where: { actorUserId: u.id, action: 'auth.mfa.enroll', result: 'success' },
        })
      ).id,
    ).toBeDefined();
    // 登録の後は管理者として使える。登録コードの再利用・再登録は 409
    expect((await call(t, { method: 'GET', url: '/api/v1/users', sid: c.sid ?? '' })).status).toBe(
      200,
    );
    expectProblem(
      await post(
        '/mfa/enroll',
        { sid: c.sid ?? '', csrf: c.body.csrfToken },
        { enrollmentCode: ENROLL_CODE },
      ),
      409,
      'MFA_ALREADY_ENROLLED',
    );
    expectProblem(
      await post(
        '/mfa/enroll/confirm',
        { sid: c.sid ?? '', csrf: c.body.csrfToken },
        { code: '123456' },
      ),
      409,
      'MFA_ALREADY_ENROLLED',
    );
  });

  it('運用 CLI の登録コード（鍵を使わない SHA-256・印つき 33 バイト）でも登録できる。誤りは失敗に数える（SEC-107）', async () => {
    const { u, l } = await pendingAdmin();
    const code = generateStrongEnrollmentCode();
    await t.owner.user.update({
      where: { id: u.id },
      data: { mfaEnrollCodeHash: asBytes(hashEnrollmentCodeSha256(code)) },
    });
    // 旧方式（アプリの HMAC）のコードでは通らない
    expectProblem(
      await post('/mfa/enroll', l, { enrollmentCode: ENROLL_CODE }),
      401,
      'MFA_ENROLLMENT_CODE_INVALID',
    );
    // 1 文字違いは通らない
    const wrong = `${code.slice(0, -1)}${code.endsWith('A') ? 'B' : 'A'}`;
    expectProblem(
      await post('/mfa/enroll', l, { enrollmentCode: wrong }),
      401,
      'MFA_ENROLLMENT_CODE_INVALID',
    );
    // 正しいコード（小文字・前後の空白でも）
    const e = await post('/mfa/enroll', l, { enrollmentCode: ` ${code.toLowerCase()} ` });
    expect(e.status).toBe(200);
    const secret = await storedSecret(u);
    const c = await post('/mfa/enroll/confirm', l, {
      code: totpCodeForStep(secret, stepAt(t.clock.now().getTime())),
    });
    expect(c.status).toBe(200);
    const done = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(done.mfaEnrollCodeHash).toBeNull();
  });

  it('登録コードがない管理者（登録コードなし・第二要素なし）は、登録を拒否される。秘密は作られない（SEC-049 ②）', async () => {
    const u = await createUser(t, { role: 'admin' }); // 開発用 seed の古い形：コードも第二要素もない
    const l = await login(t, u);
    expect(l.session.state).toBe('mfa_enrollment_required');
    for (const code of [ENROLL_CODE, '', 'x']) {
      const r = await post('/mfa/enroll', l, { enrollmentCode: code });
      expect([400, 401]).toContain(r.status);
      if (r.status === 401) expect(r.body.code).toBe('MFA_ENROLLMENT_CODE_EXPIRED');
    }
    const row = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.totpSecretEnc).toBeNull();
    expect(row.totpEnrolledAt).toBeNull();
    expectProblem(
      await post('/mfa/enroll/confirm', l, { code: '123456' }),
      409,
      'MFA_ENROLLMENT_NOT_STARTED',
    );
    // 他の API も使えないまま
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/users', sid: l.sid }),
      403,
      'MFA_ENROLLMENT_REQUIRED',
    );
  });

  it('登録コードの期限（24時間）切れは 401 MFA_ENROLLMENT_CODE_EXPIRED（失敗回数に数えない）', async () => {
    const u = await createUser(t, {
      role: 'admin',
      enrollCode: { code: ENROLL_CODE, expiresAt: new Date(Date.now() - 1_000) },
    });
    const l = await login(t, u);
    expectProblem(
      await post('/mfa/enroll', l, { enrollmentCode: ENROLL_CODE }),
      401,
      'MFA_ENROLLMENT_CODE_EXPIRED',
    );
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(u) } })).toBe(0);
  });

  it('登録コードの誤りは 401 MFA_ENROLLMENT_CODE_INVALID（失敗回数に数える）。5回でロックしセッションを削除', async () => {
    const { u, l } = await pendingAdmin();
    for (let i = 0; i < 4; i++) {
      expectProblem(
        await post('/mfa/enroll', l, { enrollmentCode: 'WRONGCODE2345678' }),
        401,
        'MFA_ENROLLMENT_CODE_INVALID',
      );
    }
    const fifth = await post('/mfa/enroll', l, { enrollmentCode: 'WRONGCODE2345678' });
    expectProblem(fifth, 401, 'ACCOUNT_LOCKED');
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
    expect(
      (await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).totpSecretEnc,
    ).toBeNull();
    // 正しい登録コードでも、ロック中は進めない
    const l2 = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: u.password },
    });
    expectProblem(l2, 401, 'ACCOUNT_LOCKED');
  });

  it('再度 enroll を呼ぶと新しい秘密に置き換える（古い秘密のコードは確認で通らない）', async () => {
    const { u, l } = await pendingAdmin();
    const first = await post('/mfa/enroll', l, { enrollmentCode: ENROLL_CODE });
    const oldSecret = await storedSecret(u);
    const second = await post('/mfa/enroll', l, { enrollmentCode: ENROLL_CODE });
    expect(second.body.secret).not.toBe(first.body.secret);
    const newSecret = await storedSecret(u);
    expect(newSecret.equals(oldSecret)).toBe(false);
    expectProblem(
      await post('/mfa/enroll/confirm', l, {
        code: totpCodeForStep(oldSecret, stepAt(t.clock.now().getTime())),
      }),
      401,
      'MFA_CODE_INVALID',
    );
    expect(
      (
        await post('/mfa/enroll/confirm', l, {
          code: totpCodeForStep(newSecret, stepAt(t.clock.now().getTime())),
        })
      ).status,
    ).toBe(200);
  });

  it('秘密の発行前の確認は 409 MFA_ENROLLMENT_NOT_STARTED', async () => {
    const { l } = await pendingAdmin();
    expectProblem(
      await post('/mfa/enroll/confirm', l, { code: '123456' }),
      409,
      'MFA_ENROLLMENT_NOT_STARTED',
    );
  });

  it('確認の誤りは失敗回数に数え、5回でロック。ロック中は正しいコードでも ACCOUNT_LOCKED', async () => {
    const { u, l } = await pendingAdmin();
    await post('/mfa/enroll', l, { enrollmentCode: ENROLL_CODE });
    for (let i = 0; i < 4; i++)
      expectProblem(
        await post('/mfa/enroll/confirm', l, { code: '000000' }),
        401,
        'MFA_CODE_INVALID',
      );
    expectProblem(await post('/mfa/enroll/confirm', l, { code: '000000' }), 401, 'ACCOUNT_LOCKED');
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it('担当者・閲覧者は 403 FORBIDDEN。登録コードの入力の検査は 400', async () => {
    const m = await createUser(t, { role: 'viewer' });
    const lm = await login(t, m);
    expectProblem(await post('/mfa/enroll', lm, { enrollmentCode: ENROLL_CODE }), 403, 'FORBIDDEN');
    expectProblem(await post('/mfa/enroll/confirm', lm, { code: '123456' }), 403, 'FORBIDDEN');
    const { l } = await pendingAdmin();
    const r = await post('/mfa/enroll', l, {});
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(r.body.errors[0]).toMatchObject({ field: 'enrollmentCode', code: 'REQUIRED' });
  });

  it('コード・秘密を監査ログ・失敗の記録に残さない', async () => {
    const { u, l } = await pendingAdmin();
    await post('/mfa/enroll', l, { enrollmentCode: 'WRONGCODE2345678' });
    const e = await post('/mfa/enroll', l, { enrollmentCode: ENROLL_CODE });
    const logs = await t.owner.auditLog.findMany({
      where: { OR: [{ actorUserId: u.id }, { targetId: u.id }] },
    });
    const text = dump(logs);
    for (const secret of [ENROLL_CODE, 'WRONGCODE2345678', e.body.secret as string])
      expect(text).not.toContain(secret);
  });
});

describe('#64 POST /auth/reauth と、重要な管理操作の再認証（SEC-007）', () => {
  it('正しいコードで reauthExpiresAt（5分後）を返し、セッション ID は変えない', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await loginAdmin(t, u);
    advance(t, 30_000 * 2);
    const r = await post('/reauth', l, { code: totpAt(t, u.totpSecret as Buffer) });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body)).toEqual(['reauthExpiresAt']);
    const ms = Date.parse(r.body.reauthExpiresAt) - t.clock.now().getTime();
    expect(Math.abs(ms - 5 * 60_000)).toBeLessThan(3_000);
    expect(r.sid).toBeUndefined();
    expect(
      (
        await t.owner.auditLog.findFirstOrThrow({
          where: { actorUserId: u.id, action: 'auth.reauth' },
        })
      ).result,
    ).toBe('success');
  });

  it('直近5分以内の再認証がなければ、重要な管理操作は 403 REAUTH_REQUIRED。再認証すれば通る', async () => {
    const admin = await createUser(t, { role: 'admin', enrolled: true });
    const target = await createUser(t, { role: 'member' });
    const l = await loginAdmin(t, admin);
    const op = () =>
      call(t, {
        method: 'POST',
        url: `/api/v1/users/${target.id}/password-reset`,
        sid: l.sid,
        csrf: l.csrf,
        body: { version: 1, initialPassword: 'Another-Passw0rd-9' },
      });
    expect((await op()).status).not.toBe(403); // ログイン時の確認の直後の5分は再入力を求めない
    advance(t, 5 * 60_000 + 1_000);
    expectProblem(await op(), 403, 'REAUTH_REQUIRED');
    const re = await post('/reauth', l, { code: totpAt(t, admin.totpSecret as Buffer) });
    expect(re.status).toBe(200);
    expect((await op()).status).not.toBe(403);
  });

  it('同じ区間のコードの再利用は拒否（ログイン時の確認で使った区間も）。失敗回数に数える', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await loginAdmin(t, u); // この区間のコードを消費済み
    expectProblem(
      await post('/reauth', l, { code: totpAt(t, u.totpSecret as Buffer) }),
      401,
      'MFA_CODE_INVALID',
    );
    expect(
      (await t.owner.loginThrottle.findUniqueOrThrow({ where: { loginKey: keyOf(u) } }))
        .failedCount,
    ).toBe(1);
    // 次の区間なら通る
    advance(t, 30_000);
    expect((await post('/reauth', l, { code: totpAt(t, u.totpSecret as Buffer) })).status).toBe(
      200,
    );
  });

  it('誤りは失敗回数に数え、5回目でロックしてセッションを削除する', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await loginAdmin(t, u);
    for (let i = 0; i < 4; i++)
      expectProblem(await post('/reauth', l, { code: '000000' }), 401, 'MFA_CODE_INVALID');
    expectProblem(await post('/reauth', l, { code: '000000' }), 401, 'ACCOUNT_LOCKED');
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
    const logs = await t.owner.auditLog.findMany({
      where: { actorUserId: u.id, action: 'auth.reauth', result: 'failure' },
    });
    expect(logs).toHaveLength(5);
  });

  it('担当者・閲覧者は 403 FORBIDDEN、未ログインは 401、CSRF なしは 403', async () => {
    const m = await createUser(t, { role: 'member' });
    const lm = await login(t, m);
    expectProblem(await post('/reauth', lm, { code: '123456' }), 403, 'FORBIDDEN');
    expectProblem(
      await call(t, { method: 'POST', url: `${A}/reauth`, body: { code: '123456' } }),
      401,
      'UNAUTHENTICATED',
    );
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await loginAdmin(t, u);
    expectProblem(
      await call(t, { method: 'POST', url: `${A}/reauth`, sid: l.sid, body: { code: '123456' } }),
      403,
      'CSRF_TOKEN_INVALID',
    );
  });

  it('第二要素の確認待ちの管理者は 403 MFA_VERIFICATION_REQUIRED', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    expectProblem(await post('/reauth', l, { code: '123456' }), 403, 'MFA_VERIFICATION_REQUIRED');
  });
});
