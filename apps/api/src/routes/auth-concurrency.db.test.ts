/**
 * ロックの確認と記録の競合（TOCTOU。SEC-053）の結合試験。同時に誤った資格を大量に送っても、照合される数が
 * 上限（5）を超えず、ロックの後の正しい資格は拒否されること。実際の件数は標準出力に出す。
 * また、成功の処理の直前にロックされた要求を成功にしないこと（成功のトランザクションでの再確認）。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Throttle from '../auth/throttle.js';
import { createSensitiveGate } from '../auth/rate-limit.js';
import { AppError } from '../http/app-error.js';
import {
  call,
  createTestApp,
  createUser,
  login,
  loginAdmin,
  loginKeyOf,
  totpAt,
  type Reply,
  type TestApp,
  type TestUser,
} from '../test-support/db-app.js';

// 確保（reserveAttempt）の直後に、試験が割り込めるようにする（ロックが確保と成功の間に入る状況を決定的に作る）。
const hooks = vi.hoisted(() => ({
  afterReserve: null as null | ((key: string) => Promise<void>),
  /** true の間、recordFailure が例外を投げる（SEC-065：照合の後の想定外の失敗）。 */
  failRecordFailure: false,
  /** true の間、成功のトランザクションの最初（lockedForSuccess）が例外を投げる（SEC-068：正しい資格の後の失敗・ロールバック）。 */
  failLockedForSuccess: false,
  /** true の間、試行の返却（refundAttempt）が例外を投げる（RV2-004）。 */
  failRefund: false,
}));
vi.mock('../auth/throttle.js', async (importOriginal) => {
  const orig = await importOriginal<typeof Throttle>();
  return {
    ...orig,
    reserveAttempt: async (db: Parameters<typeof orig.reserveAttempt>[0], key: string) => {
      const status = await orig.reserveAttempt(db, key);
      if (!status.locked && hooks.afterReserve !== null) await hooks.afterReserve(key);
      return status;
    },
    recordFailure: async (db: Parameters<typeof orig.recordFailure>[0], key: string) => {
      if (hooks.failRecordFailure) throw new Error('simulated failure after verification');
      return orig.recordFailure(db, key);
    },
    lockedForSuccess: async (db: Parameters<typeof orig.lockedForSuccess>[0], key: string) => {
      if (hooks.failLockedForSuccess)
        throw new Error('simulated failure in the success transaction');
      return orig.lockedForSuccess(db, key);
    },
    refundAttempt: async (db: Parameters<typeof orig.refundAttempt>[0], key: string) => {
      if (hooks.failRefund) throw new Error('simulated refund failure');
      return orig.refundAttempt(db, key);
    },
  };
});

let t: TestApp;
let gated: TestApp;
beforeAll(async () => {
  t = await createTestApp();
  gated = await createTestApp({ sensitiveGate: createSensitiveGate() });
});
afterAll(async () => {
  await t.close();
  await gated.close();
});
beforeEach(() => {
  hooks.afterReserve = null;
  hooks.failRecordFailure = false;
  hooks.failLockedForSuccess = false;
  hooks.failRefund = false;
});

const A = '/api/v1/auth';
const N = 20;
const ENROLL_CODE = 'ABCD2345EFGH6789';
const WRONG_PASSWORD = 'Wrong-Passw0rd-1';

const post = (app: TestApp, path: string, l: { sid: string; csrf: string }, body: unknown) =>
  call(app, { method: 'POST', url: `${A}${path}`, sid: l.sid, csrf: l.csrf, body });

const keyOf = (u: TestUser) => loginKeyOf(t.config.auth.loginKeyHmacKey, u.loginId);

/** 有効な窓（前後1区間）に入らない、誤ったコード。 */
function wrongCode(u: TestUser): string {
  const valid = new Set([-1, 0, 1].map((o) => totpAt(t, u.totpSecret as Buffer, o)));
  for (let n = 100_000; ; n++) if (!valid.has(String(n))) return String(n);
}

const auditCount = (u: TestUser, action: string, reasonCode: string) =>
  t.owner.auditLog.count({ where: { actorUserId: u.id, action, reasonCode } });

const throttle = (u: TestUser) =>
  t.owner.loginThrottle.findUnique({ where: { loginKey: keyOf(u) } });

/**
 * SEC-067：同時に N 件の誤った資格を送ると、照合に進めるのはちょうど5件で、残り 15 件は照合せずに
 * ACCOUNT_LOCKED で断られる。照合した5件の応答は、5回目の失敗でロックされるため（確保の時点で
 * すでにロックされた行を見る）ACCOUNT_LOCKED になるか、資格の誤りの code になる。
 * 内訳：照合の数（監査の失敗の行）＝5、ACCOUNT_LOCKED が 15 件以上、資格の誤りの code は5件以下、ほかの応答はない。
 */
function expectFiveVerifications(
  name: string,
  rs: Reply[],
  verified: number,
  credentialCode: string,
): void {
  report(name, rs, verified);
  expect(verified).toBe(5);
  const locked = rs.filter((r) => r.body?.code === 'ACCOUNT_LOCKED').length;
  const credential = rs.filter((r) => r.body?.code === credentialCode).length;
  expect(locked + credential).toBe(rs.length);
  expect(locked).toBeGreaterThanOrEqual(N - 5);
  expect(credential).toBeLessThanOrEqual(5);
  expect(rs.some((r) => r.status === 200)).toBe(false);
}

function report(name: string, rs: Reply[], verified: number): void {
  const codes = new Map<string, number>();
  for (const r of rs) codes.set(String(r.body?.code), (codes.get(String(r.body?.code)) ?? 0) + 1);
  process.stdout.write(
    `[SEC-053] ${name}: 同時 ${rs.length} 件 → 照合 ${verified} 件、応答 ${JSON.stringify(Object.fromEntries(codes))}\n`,
  );
}

describe('SEC-053：同時の誤りでも、照合は5件以下で、ロックの後の正しい資格は拒否される', () => {
  it('mfa/verify：誤ったコード20件を同時に送る', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l1 = await login(t, u);
    const l2 = await login(t, u); // ロックの後に正しいコードを送るための別のセッション
    const code = wrongCode(u);
    const rs = await Promise.all(
      Array.from({ length: N }, () => post(t, '/mfa/verify', l1, { code })),
    );
    const verified = await auditCount(u, 'auth.mfa.verify', 'mfa_invalid');
    expectFiveVerifications('mfa/verify', rs, verified, 'MFA_CODE_INVALID');
    expect((await throttle(u))?.lockedUntil).not.toBeNull();

    const right = await post(t, '/mfa/verify', l2, { code: totpAt(t, u.totpSecret as Buffer) });
    expect(right.status).toBe(401);
    expect(right.body.code).toBe('ACCOUNT_LOCKED');
    expect((await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).totpLastStep).toBeNull();
  });

  it('reauth：誤ったコード20件を同時に送る', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    // 別のセッションで先に確認を済ませておく（区間番号は増える向きにだけ使える）
    const l2 = await loginAdmin(t, u);
    const l1 = await login(t, u);
    const lverified = await post(t, '/mfa/verify', l1, {
      code: totpAt(t, u.totpSecret as Buffer, 1),
    });
    expect(lverified.status, JSON.stringify(lverified.body)).toBe(200);
    const ok1 = { sid: lverified.sid as string, csrf: lverified.body.csrfToken as string };
    const code = wrongCode(u);
    const rs = await Promise.all(
      Array.from({ length: N }, () => post(t, '/reauth', ok1, { code })),
    );
    const verified = await auditCount(u, 'auth.reauth', 'mfa_invalid');
    expectFiveVerifications('reauth', rs, verified, 'MFA_CODE_INVALID');

    // 正しいコードを別のセッションから送っても、ロックで断られる
    const right = await post(t, '/reauth', l2, { code: totpAt(t, u.totpSecret as Buffer, 1) });
    expect(right.status).toBe(401);
    expect(right.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('mfa/enroll：誤った登録コード20件を同時に送る', async () => {
    const u = await createUser(t, { role: 'admin', enrollCode: { code: ENROLL_CODE } });
    const l1 = await login(t, u);
    const l2 = await login(t, u);
    const rs = await Promise.all(
      Array.from({ length: N }, () =>
        post(t, '/mfa/enroll', l1, { enrollmentCode: 'WXYZ2345WXYZ2345' }),
      ),
    );
    const verified = await auditCount(u, 'auth.mfa.enroll', 'enroll_code_invalid');
    expectFiveVerifications('mfa/enroll', rs, verified, 'MFA_ENROLLMENT_CODE_INVALID');

    const right = await post(t, '/mfa/enroll', l2, { enrollmentCode: ENROLL_CODE });
    expect(right.status).toBe(401);
    expect(right.body.code).toBe('ACCOUNT_LOCKED');
    expect(
      (await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).totpSecretEnc,
    ).toBeNull();
  });

  it('mfa/enroll/confirm：誤ったコード20件を同時に送る', async () => {
    const u = await createUser(t, { role: 'admin', enrollCode: { code: ENROLL_CODE } });
    const l1 = await login(t, u);
    const l2 = await login(t, u);
    const started = await post(t, '/mfa/enroll', l1, { enrollmentCode: ENROLL_CODE });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const secret = await storedSecret(u);
    const withSecret: TestUser = { ...u, totpSecret: secret };
    const code = wrongCode(withSecret);
    const rs = await Promise.all(
      Array.from({ length: N }, () => post(t, '/mfa/enroll/confirm', l1, { code })),
    );
    const verified = await auditCount(u, 'auth.mfa.enroll', 'mfa_invalid');
    expectFiveVerifications('mfa/enroll/confirm', rs, verified, 'MFA_CODE_INVALID');

    const right = await post(t, '/mfa/enroll/confirm', l2, { code: totpAt(t, secret) });
    expect(right.status).toBe(401);
    expect(right.body.code).toBe('ACCOUNT_LOCKED');
    expect(
      (await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).totpEnrolledAt,
    ).toBeNull();
  });

  it('password：誤った現在のパスワード20件を同時に送る', async () => {
    const u = await createUser(t);
    const l1 = await login(t, u);
    const l2 = await login(t, u);
    const rs = await Promise.all(
      Array.from({ length: N }, () =>
        post(t, '/password', l1, {
          currentPassword: WRONG_PASSWORD,
          newPassword: 'Brand-New-Passw0rd-7',
        }),
      ),
    );
    const verified = await auditCount(u, 'auth.password.change', 'bad_current_password');
    expectFiveVerifications('password', rs, verified, 'CURRENT_PASSWORD_INCORRECT');

    const right = await post(t, '/password', l2, {
      currentPassword: u.password,
      newPassword: 'Brand-New-Passw0rd-7',
    });
    expect(right.status).toBe(401);
    expect(right.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('login：誤ったパスワード20件を同時に送る（Argon2 の同時数の上限の範囲）', async () => {
    const u = await createUser(t);
    const before = t.verifyCalls();
    const rs = await Promise.all(
      Array.from({ length: N }, () =>
        call(t, {
          method: 'POST',
          url: `${A}/login`,
          body: { loginId: u.loginId, password: WRONG_PASSWORD },
        }),
      ),
    );
    const verified = await t.owner.auditLog.count({
      where: { targetId: u.id, action: 'auth.login', reasonCode: 'bad_credentials' },
    });
    const argon2 = t.verifyCalls() - before;
    expectFiveVerifications('login', rs, verified, 'LOGIN_FAILED');
    // 照合しなかった 15 件は、監査に reason=locked で残る（login だけが記録する）。
    expect(
      await t.owner.auditLog.count({
        where: { targetId: u.id, action: 'auth.login', reasonCode: 'locked' },
      }),
    ).toBe(N - 5);
    process.stdout.write(
      `[SEC-053] login: Argon2 の計算 ${argon2} 回（本物のハッシュとの照合は ${verified} 回）\n`,
    );
    expect(argon2).toBe(N); // どの要求も Argon2 をちょうど1回（SEC-015）

    const right = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: u.password },
    });
    expect(right.status).toBe(401);
    expect(right.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('単独の順次の失敗は従来どおり5回目でロックし、ロック中は加算しない', async () => {
    const u = await createUser(t);
    const codes: string[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await call(t, {
        method: 'POST',
        url: `${A}/login`,
        body: { loginId: u.loginId, password: WRONG_PASSWORD },
      });
      codes.push(r.body.code);
    }
    expect(codes).toEqual([
      'LOGIN_FAILED',
      'LOGIN_FAILED',
      'LOGIN_FAILED',
      'LOGIN_FAILED',
      'ACCOUNT_LOCKED',
      'ACCOUNT_LOCKED',
      'ACCOUNT_LOCKED',
    ]);
    expect((await throttle(u))?.failedCount).toBe(0);
  });
});

async function storedSecret(u: TestUser): Promise<Buffer> {
  const { decryptTotpSecret } = await import('../auth/crypto.js');
  const row = await t.owner.user.findUniqueOrThrow({
    where: { id: u.id },
    select: { totpSecretEnc: true },
  });
  return decryptTotpSecret(Buffer.from(row.totpSecretEnc as Uint8Array), u.id, {
    keys: t.config.auth.totpKeys,
    currentKeyId: t.config.auth.totpKeyId,
  });
}

/** 確保の直後に、別の要求がロックしたことにする。 */
function lockRightAfterReserve(u: TestUser): void {
  const key = keyOf(u);
  hooks.afterReserve = async (k) => {
    if (k !== key) return;
    hooks.afterReserve = null;
    const lockedUntil = new Date(Date.now() + 15 * 60_000);
    await t.owner.loginThrottle.upsert({
      where: { loginKey: key },
      create: { loginKey: key, failedCount: 0, lockedUntil },
      update: { failedCount: 0, lockedUntil },
    });
  };
}

describe('SEC-053：成功の処理の直前にロックされた要求は、成功にしない', () => {
  it('login（担当者）：正しいパスワードでも、セッションを作らず ACCOUNT_LOCKED', async () => {
    const u = await createUser(t);
    lockRightAfterReserve(u);
    const r = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: u.password },
    });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('ACCOUNT_LOCKED');
    expect(r.sid).toBeUndefined();
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
    expect((await throttle(u))?.lockedUntil).not.toBeNull(); // ロックを消していない
    expect(await auditCount(u, 'auth.login', 'locked')).toBe(0); // 成功の記録もない
    expect(
      await t.owner.auditLog.count({
        where: { actorUserId: u.id, action: 'auth.login', result: 'success' },
      }),
    ).toBe(0);
  });

  it('mfa/verify：正しいコードでも、確認済みにせず ACCOUNT_LOCKED', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    lockRightAfterReserve(u);
    const r = await post(t, '/mfa/verify', l, { code: totpAt(t, u.totpSecret as Buffer) });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('ACCOUNT_LOCKED');
    expect((await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).totpLastStep).toBeNull();
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(1);
    expect((await throttle(u))?.lockedUntil).not.toBeNull();
  });

  it('reauth：正しいコードでも、再認証にせず ACCOUNT_LOCKED', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await loginAdmin(t, u);
    const before = await t.owner.session.findFirstOrThrow({ where: { userId: u.id } });
    lockRightAfterReserve(u);
    const r = await post(t, '/reauth', l, { code: totpAt(t, u.totpSecret as Buffer, 1) });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('ACCOUNT_LOCKED');
    const after = await t.owner.session.findFirstOrThrow({ where: { userId: u.id } });
    expect(after.reauthAt?.getTime()).toBe(before.reauthAt?.getTime());
  });

  it('password：正しい現在のパスワードでも、変更せず ACCOUNT_LOCKED', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    const hashBefore = (await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash;
    lockRightAfterReserve(u);
    const r = await post(t, '/password', l, {
      currentPassword: u.password,
      newPassword: 'Brand-New-Passw0rd-7',
    });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('ACCOUNT_LOCKED');
    expect((await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash).toBe(
      hashBefore,
    );
  });

  it('mfa/enroll：正しい登録コードでも、秘密を保存せず ACCOUNT_LOCKED', async () => {
    const u = await createUser(t, { role: 'admin', enrollCode: { code: ENROLL_CODE } });
    const l = await login(t, u);
    lockRightAfterReserve(u);
    const r = await post(t, '/mfa/enroll', l, { enrollmentCode: ENROLL_CODE });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('ACCOUNT_LOCKED');
    expect(
      (await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).totpSecretEnc,
    ).toBeNull();
  });

  it('mfa/enroll/confirm：正しいコードでも、登録を完了せず ACCOUNT_LOCKED', async () => {
    const u = await createUser(t, { role: 'admin', enrollCode: { code: ENROLL_CODE } });
    const l = await login(t, u);
    expect((await post(t, '/mfa/enroll', l, { enrollmentCode: ENROLL_CODE })).status).toBe(200);
    const secret = await storedSecret(u);
    lockRightAfterReserve(u);
    const r = await post(t, '/mfa/enroll/confirm', l, { code: totpAt(t, secret) });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('ACCOUNT_LOCKED');
    const row = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.totpEnrolledAt).toBeNull();
    expect(row.mfaEnrollCodeHash).not.toBeNull();
  });
});

describe('SEC-059：確認（#7）の時点で登録コードが消えていたら登録させない', () => {
  it('#6 の後に登録コードが消えると、正しいコードでも MFA_ENROLLMENT_CODE_EXPIRED', async () => {
    const u = await createUser(t, { role: 'admin', enrollCode: { code: ENROLL_CODE } });
    const l = await login(t, u);
    expect((await post(t, '/mfa/enroll', l, { enrollmentCode: ENROLL_CODE })).status).toBe(200);
    const secret = await storedSecret(u);
    await t.owner.user.update({
      where: { id: u.id },
      data: {
        mfaEnrollCodeHash: null,
        mfaEnrollCodeExpiresAt: null,
        mfaEnrollCodeIssuedById: null,
      },
    });
    const r = await post(t, '/mfa/enroll/confirm', l, { code: totpAt(t, secret) });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('MFA_ENROLLMENT_CODE_EXPIRED');
    expect(
      (await t.owner.user.findUniqueOrThrow({ where: { id: u.id } })).totpEnrolledAt,
    ).toBeNull();
    expect(await throttle(u)).toBeNull(); // 数えない失敗：確保した試行は返っている
  });
});

describe('SEC-053④：第二要素・再認証は、利用者ごとに同時1件・1分5件', () => {
  it('処理中にもう1件来ると 429 RATE_LIMITED（照合しない）', async () => {
    const u = await createUser(gated, { role: 'admin', enrolled: true });
    const l = await login(gated, u);
    const key = loginKeyOf(gated.config.auth.loginKeyHmacKey, u.loginId);
    let release!: () => void;
    const hold = new Promise<void>((r) => {
      release = r;
    });
    let reached!: () => void;
    const inside = new Promise<void>((r) => {
      reached = r;
    });
    hooks.afterReserve = async (k) => {
      if (k !== key) return;
      hooks.afterReserve = null;
      reached();
      await hold;
    };
    const code = '000000';
    const first = post(gated, '/mfa/verify', l, { code });
    await inside; // 1件目は確保を済ませて処理中
    const second = await post(gated, '/mfa/verify', l, { code });
    expect(second.status).toBe(429);
    expect(second.body.code).toBe('RATE_LIMITED');
    release();
    await first;
    // 2件目は照合されていない（数えられたのは1件目の1回だけ）
    expect(
      (await gated.owner.loginThrottle.findUnique({ where: { loginKey: key } }))?.failedCount,
    ).toBe(1);
  });

  it('利用者ごとの回数制限：1分に6件目は 429 RATE_LIMITED（別の利用者は影響を受けない）', async () => {
    const u = await createUser(gated, { role: 'admin', enrolled: true });
    const other = await createUser(gated, { role: 'admin', enrolled: true });
    const l = await login(gated, u);
    const lo = await login(gated, other);
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) {
      // 入力の形式違い（数えない失敗）で、ロックにかからずに件数だけ増やす
      const r = await post(gated, '/mfa/verify', l, { code: 'abc' });
      codes.push(r.body.code);
    }
    expect(codes).toEqual([
      'VALIDATION_FAILED',
      'VALIDATION_FAILED',
      'VALIDATION_FAILED',
      'VALIDATION_FAILED',
      'VALIDATION_FAILED',
      'RATE_LIMITED',
    ]);
    expect((await post(gated, '/mfa/verify', lo, { code: 'abc' })).body.code).toBe(
      'VALIDATION_FAILED',
    );
  });
});

describe('SEC-060：古い鍵 ID で暗号化された秘密は、確認の成功で現在の鍵に暗号化し直す', () => {
  it('mfa/verify と reauth の成功で、鍵 ID が現在のものになり、同じ秘密で復号できる', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true }); // 鍵 ID 1 で暗号化
    const before = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(Buffer.from(before.totpSecretEnc as Uint8Array)[1]).toBe(1);

    const k2 = await createTestApp({ configOverrides: { TOTP_ENCRYPTION_KEY_ID: '2' } });
    try {
      const l = await loginAdmin(k2, u);
      const after = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
      const blob = Buffer.from(after.totpSecretEnc as Uint8Array);
      expect(blob[1]).toBe(2);
      const { decryptTotpSecret } = await import('../auth/crypto.js');
      const secret = decryptTotpSecret(blob, u.id, {
        keys: k2.config.auth.totpKeys,
        currentKeyId: 2,
      });
      expect(secret.equals(u.totpSecret as Buffer)).toBe(true);
      // 暗号化し直した後も、次の確認（再認証）が通る
      const r = await post(k2, '/reauth', l, { code: totpAt(k2, secret, 1) });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    } finally {
      await k2.close();
    }
  });
});

/** 6経路それぞれで、誤った資格・正しい資格の要求を送る準備（SEC-065・068）。 */
interface PathCase {
  name: string;
  setup: () => Promise<{
    u: TestUser;
    /** 誤った資格の要求。 */
    wrong: () => Promise<Reply>;
    /** 正しい資格の要求（成功なら 200）。 */
    right: () => Promise<Reply>;
  }>;
}

const PATHS: PathCase[] = [
  {
    name: 'login',
    setup: async () => {
      const u = await createUser(t);
      const send = (password: string) =>
        call(t, { method: 'POST', url: `${A}/login`, body: { loginId: u.loginId, password } });
      return { u, wrong: () => send(WRONG_PASSWORD), right: () => send(u.password) };
    },
  },
  {
    name: 'password',
    setup: async () => {
      const u = await createUser(t);
      const l = await login(t, u);
      const send = (currentPassword: string) =>
        post(t, '/password', l, { currentPassword, newPassword: 'Brand-New-Passw0rd-7' });
      return { u, wrong: () => send(WRONG_PASSWORD), right: () => send(u.password) };
    },
  },
  {
    name: 'mfa/verify',
    setup: async () => {
      const u = await createUser(t, { role: 'admin', enrolled: true });
      const l = await login(t, u);
      return {
        u,
        wrong: () => post(t, '/mfa/verify', l, { code: wrongCode(u) }),
        right: () => post(t, '/mfa/verify', l, { code: totpAt(t, u.totpSecret as Buffer) }),
      };
    },
  },
  {
    name: 'mfa/enroll',
    setup: async () => {
      const u = await createUser(t, { role: 'admin', enrollCode: { code: ENROLL_CODE } });
      const l = await login(t, u);
      const send = (enrollmentCode: string) => post(t, '/mfa/enroll', l, { enrollmentCode });
      return { u, wrong: () => send('WXYZ2345WXYZ2345'), right: () => send(ENROLL_CODE) };
    },
  },
  {
    name: 'mfa/enroll/confirm',
    setup: async () => {
      const u = await createUser(t, { role: 'admin', enrollCode: { code: ENROLL_CODE } });
      const l = await login(t, u);
      const started = await post(t, '/mfa/enroll', l, { enrollmentCode: ENROLL_CODE });
      expect(started.status, JSON.stringify(started.body)).toBe(200);
      const withSecret: TestUser = { ...u, totpSecret: await storedSecret(u) };
      return {
        u,
        wrong: () => post(t, '/mfa/enroll/confirm', l, { code: wrongCode(withSecret) }),
        right: () =>
          post(t, '/mfa/enroll/confirm', l, { code: totpAt(t, withSecret.totpSecret as Buffer) }),
      };
    },
  },
  {
    name: 'reauth',
    setup: async () => {
      const u = await createUser(t, { role: 'admin', enrolled: true });
      const l = await loginAdmin(t, u);
      return {
        u,
        wrong: () => post(t, '/reauth', l, { code: wrongCode(u) }),
        right: () => post(t, '/reauth', l, { code: totpAt(t, u.totpSecret as Buffer, 1) }),
      };
    },
  },
];

describe('SEC-065：誤った資格を照合した後の想定外の例外では、確保した試行を返さない（6経路）', () => {
  it.each(PATHS)(
    '$name：誤った資格の失敗の記録（recordFailure）が例外でも、failed_count は減らない',
    async (c) => {
      const { u, wrong } = await c.setup();
      const before = (await throttle(u))?.failedCount ?? 0;
      hooks.failRecordFailure = true;
      const r = await wrong();
      hooks.failRecordFailure = false;
      expect(r.status).toBe(500);
      expect((await throttle(u))?.failedCount).toBe(before + 1); // 確保した1件が残る（返していない）
    },
  );

  it('login：例外を5回続けても確保が積み上がり、5回目でロックされる（数えられない推測にならない）', async () => {
    const u = await createUser(t);
    hooks.failRecordFailure = true;
    for (let i = 0; i < 5; i++) {
      await call(t, {
        method: 'POST',
        url: `${A}/login`,
        body: { loginId: u.loginId, password: WRONG_PASSWORD },
      });
    }
    hooks.failRecordFailure = false;
    expect((await throttle(u))?.failedCount).toBe(5);
    const right = await call(t, {
      method: 'POST',
      url: `${A}/login`,
      body: { loginId: u.loginId, password: u.password },
    });
    expect(right.status).toBe(401);
  });

  it('照合の前に終わった要求（入力の誤り）は、従来どおり試行を返す', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    const before = (await throttle(u))?.failedCount ?? 0;
    const r = await post(t, '/mfa/verify', l, { code: 'abc' });
    expect(r.status).toBe(400);
    expect((await throttle(u))?.failedCount ?? 0).toBe(before);
  });

  it('明示した「数えない結果」（規則違反の新パスワード）は試行を返す', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    const r = await post(t, '/password', l, { currentPassword: u.password, newPassword: 'short' });
    expect(r.status).toBe(400);
    expect((await throttle(u))?.failedCount ?? 0).toBe(0);
  });

  it('RV2-004：試行の返却（releaseAttempt）が失敗しても、元のエラー（400）を 500 にしない', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    hooks.failRefund = true;
    const r = await post(t, '/password', l, { currentPassword: u.password, newPassword: 'short' });
    hooks.failRefund = false;
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('VALIDATION_FAILED');
  });
});

describe('SEC-068：正しい資格の後の想定外の例外は、失敗として数えない（試行を返す）', () => {
  it.each(PATHS)(
    '$name：成功のトランザクションが失敗（ロールバック）しても、failed_count は増えない',
    async (c) => {
      const { u, right } = await c.setup();
      const before = (await throttle(u))?.failedCount ?? 0;
      hooks.failLockedForSuccess = true;
      const r = await right();
      hooks.failLockedForSuccess = false;
      expect(r.status).toBe(500);
      expect((await throttle(u))?.failedCount ?? 0).toBe(before);
    },
  );

  it('password：現在のパスワードが正しく、新パスワードのハッシュ化が SERVICE_BUSY でも、数えない', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    const busy = vi.spyOn(t.hasher, 'hash').mockRejectedValue(new AppError('SERVICE_BUSY'));
    try {
      for (let i = 0; i < 6; i++) {
        const r = await post(t, '/password', l, {
          currentPassword: u.password,
          newPassword: 'Brand-New-Passw0rd-7',
        });
        expect(r.status).toBe(503);
      }
    } finally {
      busy.mockRestore();
    }
    // 6回混雑に当たっても、ロックされない（失敗は数えていない）
    expect((await throttle(u))?.failedCount ?? 0).toBe(0);
    const ok = await post(t, '/password', l, {
      currentPassword: u.password,
      newPassword: 'Brand-New-Passw0rd-7',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('誤った資格は、従来どおり数える（失敗の記録の例外でも減らさない）', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    const before = (await throttle(u))?.failedCount ?? 0;
    hooks.failRecordFailure = true;
    await post(t, '/mfa/verify', l, { code: wrongCode(u) });
    hooks.failRecordFailure = false;
    expect((await throttle(u))?.failedCount).toBe(before + 1);
  });
});
