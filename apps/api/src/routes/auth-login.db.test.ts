/**
 * ログイン・ログアウト・セッションの取得（API 4.1 #1〜#3）の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 実行：pnpm --filter @app/api test:db
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessionSchema } from '@app/shared';
import { createPasswordHasher } from '../auth/password-hasher.js';
import { loginKeyOf } from '../auth/throttle.js';
import {
  advance,
  call,
  createTestApp,
  createUser,
  LIGHT_ARGON2,
  login,
  ORIGIN,
  uniqueSuffix,
  type Reply,
  type TestApp,
} from '../test-support/db-app.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const LOGIN = '/api/v1/auth/login';
const sha = (s: string) => createHash('sha256').update(s).digest();

function expectProblem(r: Reply, status: number, code: string) {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  expect(r.headers['content-type']).toContain('application/problem+json');
  expect(r.body.code).toBe(code);
  expect(r.body.requestId).toEqual(expect.any(String));
}

const attempt = (loginId: string, password: string, extra: object = {}) =>
  call(t, { method: 'POST', url: LOGIN, body: { loginId, password }, ...extra });

const keyOf = (loginId: string) => loginKeyOf(t.config.auth.loginKeyHmacKey, loginId);

describe('#1 POST /auth/login：成功', () => {
  it('Session を返し、Cookie は __Host-sid・HttpOnly・Secure・SameSite=Lax・Path=/（Domain なし）', async () => {
    const u = await createUser(t);
    const r = await attempt(u.loginId, u.password);
    expect(r.status).toBe(200);
    // 応答の形（API 4.1 #1）。余計なキー（ハッシュ・秘密）を含まない。
    expect(Object.keys(r.body).sort()).toEqual(
      [
        'absoluteExpiresAt',
        'csrfToken',
        'cursor',
        'idleExpiresAt',
        'idleTimeoutSeconds',
        'state',
        'user',
      ].sort(),
    );
    expect(Object.keys(r.body.user).sort()).toEqual(['displayName', 'id', 'loginId', 'role']);
    const session = sessionSchema.parse(r.body);
    expect(session).toMatchObject({
      user: { id: u.id, loginId: u.loginId, displayName: u.displayName, role: 'member' },
      state: 'ok',
      idleTimeoutSeconds: 3600,
    });
    expect(session.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // 日時は日本時間のオフセット付き。無操作60分・絶対12時間。
    expect(session.idleExpiresAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/);
    const idleMs = Date.parse(session.idleExpiresAt) - t.clock.now().getTime();
    expect(Math.abs(idleMs - 3_600_000)).toBeLessThan(5_000);
    const absMs = Date.parse(session.absoluteExpiresAt) - t.clock.now().getTime();
    expect(Math.abs(absMs - 12 * 3_600_000)).toBeLessThan(5_000);

    const cookie = r.setCookie ?? '';
    expect(cookie).toMatch(/^__Host-sid=[A-Za-z0-9_-]{43};/);
    for (const attr of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax'])
      expect(cookie).toContain(attr);
    expect(cookie).not.toMatch(/Domain=/i);

    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-api-version']).toBe('1');
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(r.body)).not.toMatch(/argon2|passwordHash|totp/i);
  });

  it('DB にはセッション ID のハッシュだけを保存する（元の値はない）', async () => {
    const u = await createUser(t);
    const r = await attempt(u.loginId, u.password);
    const rows = await t.owner.session.findMany({ where: { userId: u.id } });
    expect(rows).toHaveLength(1);
    expect(Buffer.from(rows[0]?.idHash ?? []).equals(sha(r.sid ?? ''))).toBe(true);
    expect(rows[0]?.csrfToken).toBe(r.body.csrfToken);
    expect(rows[0]?.mfaVerifiedAt).toBeNull();
  });

  it('ログイン ID は前後の空白・大文字小文字を区別せず、同じ ID として扱う', async () => {
    const u = await createUser(t);
    const r = await attempt(`  ${u.loginId.toUpperCase()} `, u.password);
    expect(r.status).toBe(200);
  });

  it('パスワードは NFKC 正規化して照合する（全角の英数字の入力でも通る）', async () => {
    const pw = 'Valid-Passw0rd-2026';
    const u = await createUser(t, { password: pw });
    const fullWidth = pw.replace(/[A-Za-z0-9]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) + 0xfee0),
    );
    expect((await attempt(u.loginId, fullWidth)).status).toBe(200);
  });

  it('古い Cookie のセッションは破棄して新しい ID を発行する（固定化の防止）', async () => {
    const u = await createUser(t);
    const first = await login(t, u);
    const second = await attempt(u.loginId, u.password, { sid: first.sid });
    expect(second.status).toBe(200);
    expect(second.sid).not.toBe(first.sid);
    expect(await t.owner.session.count({ where: { idHash: sha(first.sid) } })).toBe(0);
    const old = await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: first.sid });
    expectProblem(old, 401, 'UNAUTHENTICATED');
  });

  it('状態：担当者＝ok／初期パスワード＝password_change_required', async () => {
    const member = await createUser(t, { role: 'member' });
    const viewer = await createUser(t, { role: 'viewer', mustChangePassword: true });
    expect((await attempt(member.loginId, member.password)).body.state).toBe('ok');
    expect((await attempt(viewer.loginId, viewer.password)).body.state).toBe(
      'password_change_required',
    );
  });

  it('状態：管理者は 第二要素の確認待ち／（初期パスワードなら）パスワード変更待ち／第二要素の登録待ち', async () => {
    const enrolled = await createUser(t, {
      role: 'admin',
      enrolled: true,
      mustChangePassword: true,
    });
    const initial = await createUser(t, { role: 'admin', mustChangePassword: true });
    const unenrolled = await createUser(t, { role: 'admin' });
    // 登録済みは、初期パスワードでも先に第二要素の確認（順序：API 2.7）
    expect((await attempt(enrolled.loginId, enrolled.password)).body.state).toBe(
      'mfa_verification_required',
    );
    expect((await attempt(initial.loginId, initial.password)).body.state).toBe(
      'password_change_required',
    );
    expect((await attempt(unenrolled.loginId, unenrolled.password)).body.state).toBe(
      'mfa_enrollment_required',
    );
  });

  it('制限状態のセッションの idleExpiresAt は、作成から15分の期限', async () => {
    const u = await createUser(t, { role: 'admin' });
    const r = await attempt(u.loginId, u.password);
    expect(r.body.state).toBe('mfa_enrollment_required');
    const ms = Date.parse(r.body.idleExpiresAt) - t.clock.now().getTime();
    expect(Math.abs(ms - 15 * 60_000)).toBeLessThan(5_000);
  });

  it('監査ログ auth.login（成功）を残す', async () => {
    const u = await createUser(t);
    const r = await attempt(u.loginId, u.password, { ip: '10.1.2.3' });
    const log = await t.owner.auditLog.findFirst({
      where: { actorUserId: u.id, action: 'auth.login' },
    });
    expect(log).toMatchObject({ result: 'success', targetType: 'user', targetId: u.id });
    expect(log?.ipAddress).toBe('10.1.2.3');
    expect(log?.requestId).toBe(r.headers['x-request-id']);
  });

  it('成功したとき、担当者・閲覧者は失敗回数を消す。管理者は第二要素の成功まで消さない（コードの総当たりの回避を防ぐ）', async () => {
    const member = await createUser(t);
    await attempt(member.loginId, 'Wrong-Passw0rd-1');
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(member.loginId) } })).toBe(
      1,
    );
    await attempt(member.loginId, member.password);
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(member.loginId) } })).toBe(
      0,
    );

    const admin = await createUser(t, { role: 'admin', enrolled: true });
    await attempt(admin.loginId, 'Wrong-Passw0rd-1');
    await attempt(admin.loginId, admin.password);
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(admin.loginId) } })).toBe(
      1,
    );
  });
});

describe('#1 POST /auth/login：失敗（ID の有無を推測させない）', () => {
  it('パスワード違い・存在しない ID・無効な利用者は、同じ 401 LOGIN_FAILED で、本文も同じ', async () => {
    const u = await createUser(t);
    const inactive = await createUser(t, { isActive: false });
    const wrong = await attempt(u.loginId, 'Wrong-Passw0rd-1');
    const unknown = await attempt(`nobody-${uniqueSuffix()}`, 'Wrong-Passw0rd-1');
    const disabled = await attempt(inactive.loginId, inactive.password); // パスワードが正しくても同じ
    for (const r of [wrong, unknown, disabled]) expectProblem(r, 401, 'LOGIN_FAILED');
    const shape = (r: Reply) => ({ ...r.body, requestId: '-', instance: '-' });
    expect(shape(unknown)).toEqual(shape(wrong));
    expect(shape(disabled)).toEqual(shape(wrong));
    expect(wrong.sid).toBeUndefined();
    expect(wrong.body.title).toBe('ログイン ID またはパスワードが違います');
  });

  it('入力の検査：空・型違い・未知のキーは 400 VALIDATION_FAILED（項目ごとのコード）', async () => {
    const r1 = await call(t, { method: 'POST', url: LOGIN, body: { loginId: '', password: '' } });
    expectProblem(r1, 400, 'VALIDATION_FAILED');
    expect(r1.body.errors).toEqual([
      expect.objectContaining({ field: 'loginId', code: 'REQUIRED' }),
      expect.objectContaining({ field: 'password', code: 'REQUIRED' }),
    ]);
    const r2 = await call(t, {
      method: 'POST',
      url: LOGIN,
      body: { loginId: 1, password: 'x', extra: 1 },
    });
    expectProblem(r2, 400, 'VALIDATION_FAILED');
    expect(r2.body.errors.map((e: { code: string }) => e.code).sort()).toEqual([
      'INVALID_TYPE',
      'UNKNOWN_FIELD',
    ]);
    const r3 = await call(t, { method: 'POST', url: LOGIN, body: {} });
    expect(r3.body.errors).toHaveLength(2);
  });

  it('すべての分岐で Argon2 の照合をちょうど1回行う（SEC-015）：存在しない・無効・ロック中・誤り・成功', async () => {
    const ok = await createUser(t);
    const inactive = await createUser(t, { isActive: false });
    const locked = await createUser(t);
    for (let i = 0; i < 5; i++) await attempt(locked.loginId, 'Wrong-Passw0rd-1');

    const cases: [string, string, string][] = [
      ['存在しない ID', `nobody-${uniqueSuffix()}`, 'Wrong-Passw0rd-1'],
      ['無効な利用者', inactive.loginId, inactive.password],
      ['ロック中', locked.loginId, locked.password],
      ['パスワード違い', ok.loginId, 'Wrong-Passw0rd-1'],
      ['成功', ok.loginId, ok.password],
    ];
    for (const [name, id, pw] of cases) {
      const before = t.verifyCalls();
      await attempt(id, pw);
      expect(t.verifyCalls() - before, name).toBe(1);
    }
  });

  it('Origin も Sec-Fetch-Site もない要求は 403 CSRF_TOKEN_INVALID（ログイン CSRF。SEC-014）', async () => {
    const u = await createUser(t);
    const r = await attempt(u.loginId, u.password, { origin: false });
    expectProblem(r, 403, 'CSRF_TOKEN_INVALID');
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it('別のオリジンからのログインは 403。Sec-Fetch-Site: same-origin なら Origin なしでも通る', async () => {
    const u = await createUser(t);
    const cross = await attempt(u.loginId, u.password, { headers: { origin: 'http://evil.test' } });
    expectProblem(cross, 403, 'CSRF_TOKEN_INVALID');
    const sameSite = await attempt(u.loginId, u.password, {
      headers: { origin: ORIGIN, 'sec-fetch-site': 'same-site' },
    });
    expectProblem(sameSite, 403, 'CSRF_TOKEN_INVALID');
    const fetchMeta = await attempt(u.loginId, u.password, {
      origin: false,
      headers: { 'sec-fetch-site': 'same-origin' },
    });
    expect(fetchMeta.status).toBe(200);
  });

  it('JSON 以外の Content-Type は 415、壊れた JSON は 400 MALFORMED_REQUEST', async () => {
    const r1 = await t.app.inject({
      method: 'POST',
      url: LOGIN,
      headers: { host: 'app.test', origin: ORIGIN, 'content-type': 'text/plain' },
      payload: 'x',
    });
    expect(r1.statusCode).toBe(415);
    const r2 = await t.app.inject({
      method: 'POST',
      url: LOGIN,
      headers: { host: 'app.test', origin: ORIGIN, 'content-type': 'application/json' },
      payload: '{"loginId":',
    });
    expect(r2.statusCode).toBe(400);
    expect(JSON.parse(r2.body).code).toBe('MALFORMED_REQUEST');
  });
});

describe('#1 POST /auth/login：制御文字を含むログイン ID（BUG-011）', () => {
  // PostgreSQL の text は NUL（U+0000）を扱えず、DB の検索が 22021 で失敗して 500 になっていた。
  const controls: [string, string][] = [
    ['NUL', 'nul\u0000x'],
    ['NUL（末尾）', 'nobody\u0000'],
    ['NUL だけ', '\u0000'],
    ['NUL（先頭。trim で除かれない）', '\u0000x'],
    ['C1 制御文字（先頭。trim で除かれない）', '\u0085x'],
    ['C0 制御文字（BEL）', 'bel\u0007x'],
    ['途中の改行（LF）', 'lf\nx'],
    ['途中のタブ', 'tab\tx'],
    ['DEL', 'del\u007Fx'],
    ['C1 制御文字', 'c1\u0085x'],
  ];

  it.each(controls)(
    '%s を含む loginId は 400 VALIDATION_FAILED（loginId・INVALID_FORMAT）で、5xx にしない',
    async (_n, id) => {
      const r = await attempt(id, 'Wrong-Passw0rd-1');
      expectProblem(r, 400, 'VALIDATION_FAILED');
      expect(r.body.errors).toEqual([
        expect.objectContaining({ field: 'loginId', code: 'INVALID_FORMAT' }),
      ]);
      expect(r.sid).toBeUndefined();
    },
  );

  it('既存の利用者の ID に NUL を足しても、存在しない ID と同じ応答（ID の有無を推測させない）', async () => {
    const u = await createUser(t);
    const known = await attempt(`${u.loginId}\u0000`, u.password);
    const unknown = await attempt(`nobody-${uniqueSuffix()}\u0000`, u.password);
    for (const r of [known, unknown]) expectProblem(r, 400, 'VALIDATION_FAILED');
    const shape = (r: Reply) => ({ ...r.body, requestId: '-', instance: '-' });
    expect(shape(known)).toEqual(shape(unknown));
  });

  it('照合・失敗回数・監査ログに触れない（試行を数えず、ロックを進めない。Argon2 も呼ばない）', async () => {
    const u = await createUser(t);
    const id = `${u.loginId}\u0000`;
    const auditBefore = await t.owner.auditLog.count();
    const before = t.verifyCalls();
    for (let i = 0; i < 6; i++)
      expectProblem(await attempt(id, 'Wrong-Passw0rd-1'), 400, 'VALIDATION_FAILED');
    expect(t.verifyCalls() - before).toBe(0);
    expect(await t.owner.auditLog.count()).toBe(auditBefore);
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(id) } })).toBe(0);
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(u.loginId) } })).toBe(0);
    // 制御文字の試行のあとも、本来の ID は普通にログインできる（ロックされていない）
    const ok = await attempt(u.loginId, u.password);
    expect(ok.status).toBe(200);
  });

  it('パスワードの NUL は照合に回し、401 LOGIN_FAILED（DB に渡さないため 5xx にならない）', async () => {
    const u = await createUser(t);
    const r = await attempt(u.loginId, 'Wrong\u0000Passw0rd-1');
    expectProblem(r, 401, 'LOGIN_FAILED');
    const row = await t.owner.loginThrottle.findUniqueOrThrow({
      where: { loginKey: keyOf(u.loginId) },
    });
    expect(row.failedCount).toBe(1);
  });

  it('前後のタブ・改行は従来どおり空白として除く（trim は空白〔タブ・改行を含む〕だけを除き、先頭の NUL・C1 は除かれずに拒否される）', async () => {
    const u = await createUser(t);
    const r = await attempt(`\t${u.loginId}\n`, u.password);
    expect(r.status).toBe(200);
  });
});

describe('#1 POST /auth/login：ロック（5回で15分。NFR-008、REQ-001）', () => {
  it('5回目の失敗でロックし ACCOUNT_LOCKED（retryAfterSeconds・Retry-After）。以降はパスワードが正しくても拒否', async () => {
    const u = await createUser(t);
    for (let i = 0; i < 4; i++)
      expectProblem(await attempt(u.loginId, 'Wrong-Passw0rd-1'), 401, 'LOGIN_FAILED');
    const fifth = await attempt(u.loginId, 'Wrong-Passw0rd-1');
    expectProblem(fifth, 401, 'ACCOUNT_LOCKED');
    expect(fifth.body.retryAfterSeconds).toBeGreaterThan(890);
    expect(fifth.body.retryAfterSeconds).toBeLessThanOrEqual(900);
    expect(Number(fifth.headers['retry-after'])).toBe(fifth.body.retryAfterSeconds);

    const correct = await attempt(u.loginId, u.password);
    expectProblem(correct, 401, 'ACCOUNT_LOCKED');
    expect(correct.sid).toBeUndefined();
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it('存在しない ID も同じようにロックされ、応答の形も同じ（ID の有無を推測させない）', async () => {
    const real = await createUser(t);
    const unknownId = `nobody-${uniqueSuffix()}`;
    const results: Reply[][] = [[], []];
    for (let i = 0; i < 6; i++) {
      results[0]?.push(await attempt(real.loginId, 'Wrong-Passw0rd-1'));
      results[1]?.push(await attempt(unknownId, 'Wrong-Passw0rd-1'));
    }
    const codes = (rs: Reply[] | undefined) => rs?.map((r) => r.body.code);
    expect(codes(results[0])).toEqual(codes(results[1]));
    expect(codes(results[1])).toEqual([
      'LOGIN_FAILED',
      'LOGIN_FAILED',
      'LOGIN_FAILED',
      'LOGIN_FAILED',
      'ACCOUNT_LOCKED',
      'ACCOUNT_LOCKED',
    ]);
  });

  it('ロック中は失敗を加算せず、ロックを延長しない（締め出しの悪用を避ける）', async () => {
    const u = await createUser(t);
    for (let i = 0; i < 5; i++) await attempt(u.loginId, 'Wrong-Passw0rd-1');
    const before = await t.owner.loginThrottle.findUniqueOrThrow({
      where: { loginKey: keyOf(u.loginId) },
    });
    await attempt(u.loginId, 'Wrong-Passw0rd-1');
    await attempt(u.loginId, 'Wrong-Passw0rd-1');
    const after = await t.owner.loginThrottle.findUniqueOrThrow({
      where: { loginKey: keyOf(u.loginId) },
    });
    expect(after.lockedUntil?.getTime()).toBe(before.lockedUntil?.getTime());
    expect(after.failedCount).toBe(0);
  });

  it('ロックの期限が過ぎれば、正しいパスワードでログインでき、失敗回数の行は消える', async () => {
    const u = await createUser(t);
    for (let i = 0; i < 5; i++) await attempt(u.loginId, 'Wrong-Passw0rd-1');
    await t.owner.loginThrottle.update({
      where: { loginKey: keyOf(u.loginId) },
      data: { lockedUntil: new Date(Date.now() - 1_000) },
    });
    expect((await attempt(u.loginId, u.password)).status).toBe(200);
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(u.loginId) } })).toBe(0);
  });

  it('失敗回数は連続した回数：成功で0に戻る', async () => {
    const u = await createUser(t);
    for (let i = 0; i < 4; i++) await attempt(u.loginId, 'Wrong-Passw0rd-1');
    expect((await attempt(u.loginId, u.password)).status).toBe(200);
    for (let i = 0; i < 4; i++)
      expectProblem(await attempt(u.loginId, 'Wrong-Passw0rd-1'), 401, 'LOGIN_FAILED');
  });

  it('同時の失敗も数え落とさない（1文の条件付き UPSERT）', async () => {
    const u = await createUser(t);
    const rs = await Promise.all(
      Array.from({ length: 8 }, () => attempt(u.loginId, 'Wrong-Passw0rd-1')),
    );
    const locked = rs.filter((r) => r.body.code === 'ACCOUNT_LOCKED').length;
    expect(locked).toBeGreaterThanOrEqual(4); // 5回目以降はロック
    const row = await t.owner.loginThrottle.findUniqueOrThrow({
      where: { loginKey: keyOf(u.loginId) },
    });
    expect(row.lockedUntil).not.toBeNull();
  });

  it('login_throttles のキーは HMAC（16進64文字）で、ログイン ID の平文を保存しない（データ編 2.2.3）', async () => {
    const u = await createUser(t);
    await attempt(u.loginId, 'Wrong-Passw0rd-1');
    const key = keyOf(u.loginId);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain(u.loginId);
    expect(await t.owner.loginThrottle.count({ where: { loginKey: key } })).toBe(1);
    // 大文字小文字・前後の空白が違っても同じ行に数える
    await attempt(` ${u.loginId.toUpperCase()} `, 'Wrong-Passw0rd-1');
    const row = await t.owner.loginThrottle.findUniqueOrThrow({ where: { loginKey: key } });
    expect(row.failedCount).toBe(2);
  });

  it('監査ログ：存在する ID は target_id だけ、存在しない ID は HMAC だけ（入力の平文を残さない。SEC-013）', async () => {
    const u = await createUser(t);
    const unknownId = `nobody-${uniqueSuffix()}`;
    await attempt(u.loginId, 'Wrong-Passw0rd-1');
    await attempt(unknownId, 'Wrong-Passw0rd-1');
    // ID 欄にパスワードを打ち込む誤入力
    const typedPassword = `Secret-${uniqueSuffix()}-Passw0rd`;
    await attempt(typedPassword.toLowerCase(), 'x');

    const existing = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'auth.login', targetId: u.id, result: 'failure' },
    });
    expect(existing).toMatchObject({
      reasonCode: 'bad_credentials',
      attemptedLoginId: null,
      actorUserId: null,
    });

    const unknown = await t.owner.auditLog.findFirstOrThrow({
      where: { action: 'auth.login', attemptedLoginId: keyOf(unknownId) },
    });
    expect(unknown).toMatchObject({ result: 'failure', targetId: null });

    const all = await t.owner.auditLog.findMany({
      where: { action: 'auth.login', result: 'failure' },
    });
    const dump = JSON.stringify(all.map((a) => [a.attemptedLoginId, a.detail]));
    expect(dump).not.toContain(unknownId);
    expect(dump).not.toContain(typedPassword.toLowerCase());
  });

  it('ロックされたときの監査ログ：lockedNow、以降の試行は reason_code=locked', async () => {
    const u = await createUser(t);
    for (let i = 0; i < 5; i++) await attempt(u.loginId, 'Wrong-Passw0rd-1');
    await attempt(u.loginId, u.password);
    const logs = await t.owner.auditLog.findMany({
      where: { action: 'auth.login', targetId: u.id },
      orderBy: { id: 'asc' },
    });
    expect(logs).toHaveLength(6);
    expect(logs[4]?.detail).toEqual({ lockedNow: true });
    expect(logs[5]?.reasonCode).toBe('locked');
  });
});

describe('#1 POST /auth/login：初期パスワードの期限（REQ-058）', () => {
  it('72時間を過ぎた初期パスワードは、パスワードが正しいときだけ INITIAL_PASSWORD_EXPIRED。失敗回数に数えない', async () => {
    const u = await createUser(t, {
      mustChangePassword: true,
      initialPasswordExpiresAt: new Date(Date.now() - 1_000),
    });
    expectProblem(await attempt(u.loginId, 'Wrong-Passw0rd-1'), 401, 'LOGIN_FAILED'); // 誤りは区別しない
    await t.owner.loginThrottle.deleteMany({ where: { loginKey: keyOf(u.loginId) } });
    for (let i = 0; i < 6; i++)
      expectProblem(await attempt(u.loginId, u.password), 401, 'INITIAL_PASSWORD_EXPIRED');
    expect(await t.owner.loginThrottle.count({ where: { loginKey: keyOf(u.loginId) } })).toBe(0);
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
    const log = await t.owner.auditLog.findFirstOrThrow({
      where: { targetId: u.id, reasonCode: 'initial_password_expired' },
    });
    expect(log.action).toBe('auth.login');
  });

  it('期限内（境界：期限の直前）はログインできる', async () => {
    const u = await createUser(t, {
      mustChangePassword: true,
      initialPasswordExpiresAt: new Date(Date.now() + 60_000),
    });
    expect((await attempt(u.loginId, u.password)).status).toBe(200);
  });
});

describe('#1 POST /auth/login：再ハッシュ（データ編 2.12(8)）', () => {
  it('パラメータが古いハッシュは、ログイン成功の応答の後に新しいパラメータで更新する', async () => {
    const u = await createUser(t);
    const old = await createPasswordHasher({ params: { ...LIGHT_ARGON2, timeCost: 2 } }).hash(
      u.password,
    );
    await t.owner.user.update({ where: { id: u.id }, data: { passwordHash: old } });
    expect((await attempt(u.loginId, u.password)).status).toBe(200);
    for (let i = 0; i < 50; i++) {
      const row = await t.owner.user.findUniqueOrThrow({ where: { id: u.id } });
      if (row.passwordHash !== old) {
        expect(row.passwordHash).toContain(
          `m=${LIGHT_ARGON2.memoryCost},t=${LIGHT_ARGON2.timeCost},p=1`,
        );
        // 更新後も同じパスワードで入れる
        expect((await attempt(u.loginId, u.password)).status).toBe(200);
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('再ハッシュが反映されませんでした');
  });
});

describe('#2 POST /auth/logout', () => {
  it('204・Cookie の削除・セッションの削除・監査ログ。以降その Cookie は使えない', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    const r = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/logout',
      sid: l.sid,
      csrf: l.csrf,
    });
    expect(r.status).toBe(204);
    expect(r.body).toBeNull();
    expect(r.setCookie).toMatch(/^__Host-sid=;.*Max-Age=0/);
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid }),
      401,
      'UNAUTHENTICATED',
    );
    const log = await t.owner.auditLog.findFirst({
      where: { actorUserId: u.id, action: 'auth.logout' },
    });
    expect(log?.result).toBe('success');
  });

  it('どの状態でも使える（制限状態のセッションでもログアウトできる）', async () => {
    const u = await createUser(t, { mustChangePassword: true });
    const l = await login(t, u);
    expect(l.session.state).toBe('password_change_required');
    expect(
      (await call(t, { method: 'POST', url: '/api/v1/auth/logout', sid: l.sid, csrf: l.csrf }))
        .status,
    ).toBe(204);
  });

  it('セッションがなくても・失効していても 204', async () => {
    expect(
      (await call(t, { method: 'POST', url: '/api/v1/auth/logout', origin: false })).status,
    ).toBe(204);
    expect(
      (await call(t, { method: 'POST', url: '/api/v1/auth/logout', sid: 'A'.repeat(43) })).status,
    ).toBe(204);
    const u = await createUser(t);
    const l = await login(t, u);
    advance(t, 61 * 60_000);
    expect(
      (await call(t, { method: 'POST', url: '/api/v1/auth/logout', sid: l.sid, csrf: l.csrf }))
        .status,
    ).toBe(204);
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it('CSRF トークンが違えば 403 で、セッションは残る', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    for (const csrf of [undefined, 'wrong', l.csrf.slice(0, -1)]) {
      expectProblem(
        await call(t, {
          method: 'POST',
          url: '/api/v1/auth/logout',
          sid: l.sid,
          ...(csrf === undefined ? {} : { csrf }),
        }),
        403,
        'CSRF_TOKEN_INVALID',
      );
    }
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(1);
  });
});

describe('#3 GET /auth/session と、セッションの失効', () => {
  it('ログイン済みなら Session（現在の状態を DB から判定）。CSRF トークンはログイン時と同じ', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    const r = await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid });
    expect(r.status).toBe(200);
    expect(sessionSchema.parse(r.body)).toMatchObject({
      state: 'ok',
      csrfToken: l.csrf,
      user: { id: u.id },
    });
    expect(Number.isInteger(r.body.cursor)).toBe(true);
    expect(r.sid).toBeUndefined(); // セッション ID は変えない
  });

  it('未ログイン・形式違いの Cookie・存在しないセッションは 401 UNAUTHENTICATED', async () => {
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session' }),
      401,
      'UNAUTHENTICATED',
    );
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: 'short' }),
      401,
      'UNAUTHENTICATED',
    );
    const r = await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: 'B'.repeat(43) });
    expectProblem(r, 401, 'UNAUTHENTICATED');
    expect(r.setCookie).toMatch(/Max-Age=0/); // 無効な Cookie は削除する
  });

  it('GET /auth/session は操作に数える：60秒以内でも最後の操作の時刻を必ず更新する（［続ける］。API 2.1）', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    advance(t, 10_000);
    const r = await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid });
    const row = await t.owner.session.findFirstOrThrow({ where: { userId: u.id } });
    expect(Math.abs(row.lastActivityAt.getTime() - t.clock.now().getTime())).toBeLessThan(1_000);
    const idleMs = Date.parse(r.body.idleExpiresAt) - t.clock.now().getTime();
    expect(Math.abs(idleMs - 3_600_000)).toBeLessThan(2_000);
  });

  it('無操作60分で失効する：59分は有効、60分で 401 になりセッションを削除し Cookie も消す', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    advance(t, 59 * 60_000);
    expect((await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid })).status).toBe(
      200,
    ); // 延長される
    advance(t, 59 * 60_000);
    expect((await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid })).status).toBe(
      200,
    );
    advance(t, 60 * 60_000);
    const r = await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid });
    expectProblem(r, 401, 'UNAUTHENTICATED');
    expect(r.setCookie).toMatch(/Max-Age=0/);
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it('絶対期限（作成から12時間）で失効する。操作を続けていても延びない', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    let valid = 0;
    for (;;) {
      advance(t, 50 * 60_000); // 50分ごとに操作する（無操作60分には当たらない）
      const r = await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid });
      if (r.status !== 200) {
        expectProblem(r, 401, 'UNAUTHENTICATED');
        break;
      }
      valid += 1;
      if (valid > 20) throw new Error('絶対期限で失効しませんでした');
    }
    expect(valid).toBe(14); // 700 分までは有効、750 分（12 時間 = 720 分を超える）で失効
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it('制限状態のセッションは、その段階に入ってから15分で失効する', async () => {
    const u = await createUser(t, { mustChangePassword: true });
    const l = await login(t, u);
    advance(t, 14 * 60_000);
    expect((await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid })).status).toBe(
      200,
    );
    advance(t, 2 * 60_000);
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid }),
      401,
      'UNAUTHENTICATED',
    );
  });

  it('利用者が無効化されたら 401（セッションを削除）', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    await t.owner.user.update({ where: { id: u.id }, data: { isActive: false } });
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid }),
      401,
      'UNAUTHENTICATED',
    );
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it('ログインの後で初期パスワードの期限が切れたら、次の要求から INITIAL_PASSWORD_EXPIRED（401）', async () => {
    const u = await createUser(t, { mustChangePassword: true });
    const l = await login(t, u);
    await t.owner.user.update({
      where: { id: u.id },
      data: { initialPasswordExpiresAt: new Date(Date.now() - 1_000) },
    });
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/auth/session', sid: l.sid }),
      401,
      'INITIAL_PASSWORD_EXPIRED',
    );
    expect(await t.owner.session.count({ where: { userId: u.id } })).toBe(0);
  });

  it('制限状態の API 制限：パスワード変更待ちの利用者は、許された API 以外が 403 PASSWORD_CHANGE_REQUIRED', async () => {
    const u = await createUser(t, { mustChangePassword: true });
    const l = await login(t, u);
    expectProblem(
      await call(t, { method: 'GET', url: '/api/v1/users/directory', sid: l.sid }),
      403,
      'PASSWORD_CHANGE_REQUIRED',
    );
  });

  it('保守モードのときは /api/v1 の全 API が 503 MAINTENANCE', async () => {
    const m = await createTestApp({ configOverrides: { MAINTENANCE_MODE: 'true' } });
    try {
      const r = await call(m, { method: 'GET', url: '/api/v1/auth/session' });
      expectProblem(r, 503, 'MAINTENANCE');
      expect(r.headers['retry-after']).toBeDefined();
    } finally {
      await m.close();
    }
  });
});
