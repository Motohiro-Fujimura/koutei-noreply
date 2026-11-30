/**
 * ST-04（NFR-013・TC-313）：エラーのログに秘密が出ていないことの実測のための「操作」を起こす。
 *  - API の標準出力は、playwright.st04.config.ts（stdout を通す・LOG_LEVEL=debug）で採取する。この spec は採取しない。
 *  - 試験の中で使った秘密の値（パスワード・TOTP の秘密・セッションの値・CSRF のトークン・登録コードなど）を、
 *    環境変数 ST04_VALUES_FILE の JSON に書く（git 管理外の場所を指定する）。値は画面にも結果にも出さない。
 *    検索は tests/e2e/st04-scan.mjs が行う。
 *  - 専用の設定（playwright.st04.config.ts）が立てる印（E2E_DEDICATED=st04）と ST04_VALUES_FILE（空でない）の両方がそろわなければ
 *    全件スキップ。通常の pnpm e2e では対象にもならない（playwright.config.ts の testIgnore。RVF-066）。
 *  - ST04_VALUES_FILE がリポジトリの中を指すときは tests/e2e/.output/ の下だけを許す（git 管理外。RVF-068）。
 *    書き込みは mode 0o600。値は途中で落ちても残るよう finally で保存する（RVF-069）。
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';
import { loadState } from '../support/accounts.js';
import { userId } from '../support/data.js';
import { WEB_ORIGIN } from '../support/env.js';
import { clearLoginThrottles, setReauthAgo } from '../support/time.js';
import { decodeBase32, nextTotpCode, stepAt, totpCodeForStep } from '../support/totp.js';
import { expect, test } from '../fixtures/index.js';

const RAW_VALUES_FILE = (process.env['ST04_VALUES_FILE'] ?? '').trim();
const VALUES_FILE = RAW_VALUES_FILE === '' ? undefined : resolve(RAW_VALUES_FILE);
test.skip(
  process.env['E2E_DEDICATED'] !== 'st04' || VALUES_FILE === undefined,
  'ST-04 専用の設定（playwright.st04.config.ts）と ST04_VALUES_FILE がそろっていない',
);

/** base の下（base 自身を除く）にあるか。 */
function isUnder(base: string, p: string): boolean {
  const r = relative(base, p);
  return r !== '' && !r.startsWith('..') && !isAbsolute(r);
}
/** リポジトリの中を指すなら tests/e2e/.output/ の下だけを許す（秘密の値の JSON を git 管理の近くに置かない）。 */
function assertValuesPath(p: string): void {
  const repoRoot = resolve(import.meta.dirname, '..', '..', '..');
  const allowed = resolve(import.meta.dirname, '..', '.output');
  if (isUnder(repoRoot, p) && !isUnder(allowed, p)) {
    throw new Error(
      'ST04_VALUES_FILE がリポジトリの中です。tests/e2e/.output/ の下か、リポジトリの外にしてください',
    );
  }
}

interface Entry {
  kind: string;
  label: string;
  value: string;
}
const entries: Entry[] = [];
const rnd = (prefix: string): string => `${prefix}${randomBytes(9).toString('hex')}`;
function note(kind: string, label: string, value: string): string {
  if (value !== '' && !entries.some((e) => e.kind === kind && e.value === value)) {
    entries.push({ kind, label, value });
  }
  return value;
}
function save(): void {
  if (VALUES_FILE === undefined) return;
  mkdirSync(dirname(VALUES_FILE), { recursive: true });
  writeFileSync(VALUES_FILE, JSON.stringify({ entries }), { encoding: 'utf8', mode: 0o600 });
  writeFileSync(`${VALUES_FILE}.probes.json`, JSON.stringify({ probes }), {
    encoding: 'utf8',
    mode: 0o600,
  });
  writeFileSync(`${VALUES_FILE}.ops.txt`, log.join('\n'), { encoding: 'utf8', mode: 0o600 });
}

const log: string[] = []; // 操作と状態コードだけ（値は含めない）
/**
 * BUG-013・SEC-217 の確認用：要求の識別子（x-request-id）と、ログの行に `userId` が入っているべきか。
 * 内部 ID・要求の識別子だけで、秘密ではない。`st04-userid.mjs` が API の標準出力と突き合わせる。
 */
interface Probe {
  label: string;
  status: number;
  reqId: string;
  /** 入っているべき利用者の内部 ID。null は「入っていてはならない」（未認証・無効なセッション） */
  expectUserId: string | null;
}
const probes: Probe[] = [];
type Json = Record<string, unknown>;

/** 返ってきた JSON の中の秘密らしい文字列を、検索の対象に足す（型は項目名で決める）。 */
function harvest(label: string, body: unknown, depth = 0): void {
  if (body === null || typeof body !== 'object' || depth > 4) return;
  for (const [k, v] of Object.entries(body as Json)) {
    if (typeof v === 'string' && /enrollmentCode/i.test(k)) note('登録コード', label, v);
    else if (typeof v === 'string' && /^secret$/i.test(k)) note('TOTPの秘密', label, v);
    else if (typeof v === 'string' && /csrf/i.test(k)) note('CSRFトークン', label, v);
    else if (typeof v === 'string' && /otpauth/i.test(k)) {
      const m = /secret=([A-Z2-7]+)/i.exec(v);
      if (m?.[1]) note('TOTPの秘密', label, m[1]);
    } else if (typeof v === 'object') harvest(label, v, depth + 1);
  }
}

/** 認証系の要求は 1 分 20 回までの制限があるため、意図した制限の確認（最後の連打）以外では 17 回/分に収める。 */
const authTimes: number[] = [];
const sensitiveTimes = new Map<string, number[]>();
async function gate(path: string, paced = true, who = ''): Promise<void> {
  if (!paced || !path.startsWith('/auth/')) return;
  // 第二要素・再認証は利用者ごとに 1 分 5 回まで（SEC-053④）。4 回/分に収める
  if (path.startsWith('/auth/mfa/') || path === '/auth/reauth') {
    const t = sensitiveTimes.get(who) ?? [];
    sensitiveTimes.set(who, t);
    for (;;) {
      const now = Date.now();
      while (t.length > 0 && now - (t[0] ?? 0) > 61_000) t.shift();
      if (t.length < 4) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    t.push(Date.now());
  }
  for (;;) {
    const now = Date.now();
    while (authTimes.length > 0 && now - (authTimes[0] ?? 0) > 61_000) authTimes.shift();
    if (authTimes.length < 17) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  authTimes.push(Date.now());
}
let pacing = true;

interface CallOpts {
  csrf?: boolean;
  origin?: string | null;
  raw?: string;
  /** 要求の識別子を記録し、ログの `userId` を確かめる（expectUserId：入るべき ID、null は入ってはならない） */
  probe?: { label: string; expectUserId: string | null };
}

class Client {
  csrf: string | null = null;
  constructor(
    readonly ctx: APIRequestContext,
    readonly name: string,
  ) {}
  async token(refresh = false): Promise<string> {
    if (this.csrf === null || refresh) {
      await gate('/auth/session', pacing);
      const res = await this.ctx.get('/api/v1/auth/session');
      const json = (await res.json().catch(() => ({}))) as { csrfToken?: string };
      this.csrf = json.csrfToken ?? '';
      if (this.csrf) note('CSRFトークン', this.name, this.csrf);
    }
    return this.csrf;
  }
  async cookies(): Promise<void> {
    for (const c of (await this.ctx.storageState()).cookies) {
      note('セッションの値', this.name, c.value);
    }
  }
  async call(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    opts: CallOpts = {},
  ): Promise<{ status: number; body: unknown }> {
    const headers: Record<string, string> = {};
    if (opts.origin !== null) headers['Origin'] = opts.origin ?? WEB_ORIGIN;
    if (method !== 'GET' && opts.csrf !== false) headers['X-CSRF-Token'] = await this.token();
    if (opts.raw !== undefined) headers['Content-Type'] = 'application/json';
    await gate(path, pacing, this.name);
    const res = await this.ctx.fetch(`/api/v1${path}`, {
      method,
      headers,
      ...(opts.raw !== undefined
        ? { data: Buffer.from(opts.raw, 'utf8') }
        : body === undefined
          ? {}
          : { data: body }),
    });
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (opts.probe) {
      probes.push({
        label: opts.probe.label,
        status: res.status(),
        reqId: res.headers()['x-request-id'] ?? '',
        expectUserId: opts.probe.expectUserId,
      });
    }
    harvest(`${this.name} ${method} ${path}`, parsed);
    log.push(`${this.name}\t${method} ${path}\t${res.status()}`);
    return { status: res.status(), body: parsed };
  }
  async login(loginId: string, password: string): Promise<number> {
    const r = await this.call('POST', '/auth/login', { loginId, password });
    await this.cookies();
    await this.token(true);
    return r.status;
  }
}

async function newClient(name: string): Promise<Client> {
  const ctx = await pwRequest.newContext({ baseURL: WEB_ORIGIN });
  const c = new Client(ctx, name);
  await c.token();
  return c;
}

/** 有効な区間から十分に離れた、6 桁の誤りのコード。 */
function badCode(secret: Buffer, label: string): string {
  return note('TOTPのコード（誤り）', label, totpCodeForStep(secret, stepAt(Date.now()) - 40));
}
async function goodCode(loginId: string, secret: Buffer, label: string): Promise<string> {
  return note('TOTPのコード（正）', label, await nextTotpCode(loginId, secret));
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

const NIL_ID = '00000000-0000-4000-8000-000000000000';

async function scenario(): Promise<void> {
  const { accounts } = loadState();
  const admin = accounts.admin;
  const member = accounts.memberA;
  const adminSecret = Buffer.from(admin.totpSecretHex ?? '', 'hex');
  note('パスワード', 'admin（正）', admin.password);
  note('パスワード', 'memberA（正）', member.password);
  note('パスワード', 'viewer（正）', accounts.viewer.password);
  note('パスワード', 'disabled（正）', accounts.disabled.password);
  note('パスワード', 'adminFresh（初期）', accounts.adminFresh.password);
  note('TOTPの秘密', 'admin（16進）', admin.totpSecretHex ?? '');
  note('TOTPの秘密', 'admin（Base32）', base32(adminSecret));
  if (accounts.adminFresh.enrollmentCode) {
    note('登録コード', 'adminFresh', accounts.adminFresh.enrollmentCode);
  }

  // ---- 1. ログインの失敗（誤ったパスワード・存在しない ID・空・不正な JSON・長すぎる入力・ロック）
  const c1 = await newClient('未ログイン');
  const wrongPw = (n: string): string => note('パスワード', `誤り${n}`, rnd('Wr0ng-Pw-'));
  expect(
    (await c1.call('POST', '/auth/login', { loginId: member.loginId, password: wrongPw('1') }))
      .status,
  ).toBe(401);
  expect(
    (await c1.call('POST', '/auth/login', { loginId: rnd('nobody-'), password: wrongPw('2') }))
      .status,
  ).toBe(401);
  await c1.call('POST', '/auth/login', { loginId: member.loginId, password: '' });
  await c1.call('POST', '/auth/login', { loginId: member.loginId, password: 'x'.repeat(5000) });
  await c1.call('POST', '/auth/login', undefined, {
    raw: `{"loginId":"${member.loginId}","password":"${wrongPw('3')}`,
  });
  await c1.call('POST', '/auth/login', {
    loginId: member.loginId,
    password: wrongPw('4'),
    extra: wrongPw('5'),
  });
  for (let i = 0; i < 5; i++) {
    await c1.call('POST', '/auth/login', {
      loginId: accounts.viewer.loginId,
      password: wrongPw(`v${i}`),
    });
  }
  await c1.call('POST', '/auth/login', {
    loginId: accounts.viewer.loginId,
    password: accounts.viewer.password,
  }); // ロック中
  await clearLoginThrottles();
  await c1.call('POST', '/auth/login', {
    loginId: accounts.disabled.loginId,
    password: accounts.disabled.password,
  }); // 無効化済み
  await c1.call(
    'POST',
    '/auth/login',
    { loginId: member.loginId, password: wrongPw('6') },
    { csrf: false },
  );
  await c1.call(
    'POST',
    '/auth/login',
    { loginId: member.loginId, password: wrongPw('7') },
    { origin: 'http://evil.example' },
  );

  // ---- 2. 担当者：ログイン成功 → パスワード変更（現在の誤り・弱い・同じ・成功）→ 古いセッション
  const m = await newClient('担当者');
  expect(await m.login(member.loginId, member.password)).toBe(200);
  const curWrong = note('パスワード', '誤りの現在のパスワード', rnd('Cur-Wr0ng-'));
  const nextOk = note('パスワード', '変更案（誤りの現在で送る）', `Nx-${rnd('')}-Zq9`);
  await m.call('POST', '/auth/password', { currentPassword: curWrong, newPassword: nextOk });
  const weak = note('パスワード', '弱い新パスワード', 'Ab1');
  await m.call('POST', '/auth/password', { currentPassword: member.password, newPassword: weak });
  await m.call('POST', '/auth/password', {
    currentPassword: member.password,
    newPassword: member.password,
  });
  const memberNew = note('パスワード', 'memberA（変更後）', `Chg-${rnd('')}-Qz4`);
  const ch = await m.call('POST', '/auth/password', {
    currentPassword: member.password,
    newPassword: memberNew,
  });
  log.push(`パスワード変更の結果\t${ch.status}`);
  // パスワード変更で CSRF のトークンが替わるため取り直す（取り直さないと以後の 403 が CSRF 由来になり、ログアウトも通らない）
  await m.token(true);
  const memberUid = await userId(member.loginId);
  const adminUid = await userId(admin.loginId);
  await m.call('GET', `/users/${NIL_ID}`);
  await m.call('GET', `/tasks/${NIL_ID}`, undefined, {
    probe: { label: '担当者 GET /tasks/{なし}（404）', expectUserId: memberUid },
  });
  await m.call(
    'POST',
    '/users',
    { loginId: rnd('x'), displayName: 'x', role: 'member', initialPassword: rnd('Init-Pw-') },
    { probe: { label: '担当者 POST /users（権限なし 403）', expectUserId: memberUid } },
  ); // 権限なし
  await m.call(
    'PATCH',
    `/users/${NIL_ID}`,
    { version: 1 },
    {
      csrf: false,
      probe: { label: '担当者 PATCH /users（CSRF なし 403）', expectUserId: memberUid },
    },
  );
  await m.call('GET', '/users', undefined, {
    probe: { label: '担当者 GET /users（403）', expectUserId: memberUid },
  });
  const oldCookies = (await m.ctx.storageState()).cookies;
  await m.call('POST', '/auth/logout');
  const stale = await pwRequest.newContext({
    baseURL: WEB_ORIGIN,
    storageState: { cookies: oldCookies, origins: [] },
  });
  const sc = new Client(stale, '古いセッション');
  await sc.call('GET', '/auth/session');
  await sc.call('GET', '/tasks', undefined, {
    probe: { label: '古い（ログアウト済みの）セッション GET /tasks（401）', expectUserId: null },
  });
  const fakeSid = note('セッションの値', '偽のセッション', rnd('fake-sid-'));
  const fake = await pwRequest.newContext({
    baseURL: WEB_ORIGIN,
    extraHTTPHeaders: { Cookie: `__Host-sid=${fakeSid}` },
  });
  await new Client(fake, '偽セッション').call('GET', '/tasks', undefined, {
    probe: { label: '偽のセッション GET /tasks（401）', expectUserId: null },
  });
  await new Client(await pwRequest.newContext({ baseURL: WEB_ORIGIN }), 'Cookie なし').call(
    'GET',
    '/tasks',
    undefined,
    { probe: { label: 'Cookie なし GET /tasks（401）', expectUserId: null } },
  );
  const m2 = await newClient('担当者（再）');
  await m2.login(member.loginId, memberNew);

  // ---- 3. 管理者：MFA（誤り→正）・再認証（誤り→正）・ユーザー登録・リセット
  const a = await newClient('管理者');
  await a.call('POST', '/auth/login', { loginId: admin.loginId, password: admin.password });
  await a.cookies();
  await a.token(true);
  await a.call('POST', '/auth/mfa/verify', { code: badCode(adminSecret, '管理者のMFA') });
  await a.call('POST', '/auth/mfa/verify', { code: 'abc' });
  const mfa = await a.call('POST', '/auth/mfa/verify', {
    code: await goodCode(admin.loginId, adminSecret, '管理者のMFA'),
  });
  expect(mfa.status).toBeLessThan(300);
  await a.cookies();
  await a.token(true);

  await setReauthAgo(admin.loginId, 10 * 60_000);
  const newAdminId = rnd('st04-adm-').slice(0, 24);
  const initPw1 = note('パスワード', '新しい管理者の初期', `Ini-${rnd('')}-Mk5`);
  const needReauth = await a.call('POST', '/users', {
    loginId: newAdminId,
    displayName: 'ST04管理者',
    role: 'admin',
    initialPassword: initPw1,
  });
  log.push(`再認証なしの管理者の登録\t${needReauth.status}`);
  await a.call('POST', '/auth/reauth', { code: badCode(adminSecret, '再認証') });
  await a.call('POST', '/auth/reauth', { code: '12' });
  await a.call('POST', '/auth/reauth', {
    code: await goodCode(admin.loginId, adminSecret, '再認証'),
  });
  const shortPw = note('パスワード', '短い初期パスワード', 'Sh0rt-pw');
  await a.call('POST', '/users', {
    loginId: newAdminId,
    displayName: 'ST04管理者',
    role: 'admin',
    initialPassword: shortPw,
  });
  const reg = await a.call('POST', '/users', {
    loginId: newAdminId,
    displayName: 'ST04管理者',
    role: 'admin',
    initialPassword: initPw1,
  });
  log.push(`管理者の登録\t${reg.status}`);
  await a.call('POST', '/users', {
    loginId: newAdminId,
    displayName: 'ST04別名',
    role: 'member',
    initialPassword: initPw1,
  }); // 重複
  const idAsPw = note('パスワード', 'ログイン ID と同じ', rnd('same-id-'));
  await a.call('POST', '/users', {
    loginId: idAsPw,
    displayName: 'ST04同じID',
    role: 'member',
    initialPassword: idAsPw,
  });
  const memId = rnd('st04-mem-').slice(0, 24);
  const initPw2 = note('パスワード', '新しい担当者の初期', `Ini-${rnd('')}-Mk6`);
  const memReg = await a.call('POST', '/users', {
    loginId: memId,
    displayName: 'ST04担当者',
    role: 'member',
    initialPassword: initPw2,
  });
  const memBody = memReg.body as { id?: string; version?: number } | null;
  if (memBody?.id) {
    const resetPw = note('パスワード', 'リセット後の初期', `Rst-${rnd('')}-Ln8`);
    await a.call('POST', `/users/${memBody.id}/password-reset`, {
      version: memBody.version,
      initialPassword: shortPw,
    });
    await a.call('POST', `/users/${memBody.id}/password-reset`, {
      version: 999,
      initialPassword: resetPw,
    });
    await a.call('POST', `/users/${memBody.id}/password-reset`, {
      version: memBody.version,
      initialPassword: resetPw,
    });
    await a.call('POST', `/users/${memBody.id}/mfa-reset`, { version: 999 });
  }

  // ---- 4. 新しい管理者：初期パスワードの変更 → 登録コードで TOTP の登録（誤り→正）→ 登録コードの再利用
  const regBody = reg.body as { enrollmentCode?: string } | null;
  const na = await newClient('新しい管理者');
  expect(await na.login(newAdminId, initPw1)).toBeLessThan(300);
  const newPw = note('パスワード', '新しい管理者（変更後）', `Nw-${rnd('')}-Hs3`);
  await na.call('POST', '/auth/password', {
    currentPassword: note('パスワード', '誤りの現在（新管理者）', rnd('Cur-Bad-')),
    newPassword: newPw,
  });
  await na.call('POST', '/auth/password', { currentPassword: initPw1, newPassword: newPw });
  const na2 = await newClient('新しい管理者（再ログイン）');
  await na2.login(newAdminId, newPw);
  await na2.call('POST', '/auth/mfa/enroll', {
    enrollmentCode: note('登録コード', '誤りの登録コード', rnd('BAD-CODE-')),
  });
  const en = await na2.call('POST', '/auth/mfa/enroll', {
    enrollmentCode: regBody?.enrollmentCode ?? 'none',
  });
  const enBody = en.body as { secret?: string } | null;
  if (enBody?.secret) {
    const sec = decodeBase32(enBody.secret);
    note('TOTPの秘密', '新しい管理者（16進）', sec.toString('hex'));
    await na2.call('POST', '/auth/mfa/enroll/confirm', { code: badCode(sec, '登録の確認') });
    await na2.call('POST', '/auth/mfa/enroll/confirm', {
      code: await goodCode(newAdminId, sec, '登録の確認'),
    });
  }
  await na2.call('POST', '/auth/mfa/enroll', { enrollmentCode: regBody?.enrollmentCode ?? 'none' }); // 使用済みの再利用

  // ---- 5. CSV の取り込みの失敗（見出し・値・形式・空・大きすぎる・複数部分でない）
  const marker = note('CSVの試験用の語', '取り込みの失敗', rnd('CSV-MARK-'));
  const hdr =
    '案件区分,案件名,タスク,進捗ステータス,予定納期,予定工数(h),予定担当者,実担当者,開始日時,終了日時,実工数(h),工程,予定開始日,進捗率,メモ';
  const upload = async (name: string, bytes: Buffer, mime = 'text/csv'): Promise<void> => {
    const res = await a.ctx.fetch('/api/v1/csv-imports', {
      method: 'POST',
      headers: { Origin: WEB_ORIGIN, 'X-CSRF-Token': await a.token() },
      multipart: { file: { name, mimeType: mime, buffer: bytes } },
    });
    log.push(`管理者\tPOST /csv-imports（${name}）\t${res.status()}`);
  };
  await upload('bad-header.csv', Buffer.from(`FEFFNo.,x,y\r\n1,${marker},${marker}\r\n`, 'utf8'));
  await upload(
    'bad-values.csv',
    Buffer.from(
      `FEFFNo.,${hdr}\r\n1,Q,${marker},${marker},not-a-date,abc,nobody,,,,,,,999,${marker}\r\n`,
      'utf8',
    ),
  );
  await upload('binary.csv', randomBytes(300));
  await upload('empty.csv', Buffer.alloc(0));
  await upload('big.csv', Buffer.alloc(6 * 1024 * 1024, 0x41));
  await upload('notcsv.txt', Buffer.from(marker, 'utf8'), 'text/plain');
  await a.call('POST', '/csv-imports', { not: 'multipart' });
  await a.call('GET', `/csv-imports/${NIL_ID}`);
  await a.call('POST', `/csv-imports/${NIL_ID}/commit`, {});

  // ---- 6. そのほかの不正な要求
  await a.call('PATCH', '/users/not-a-uuid', { version: 1 });
  await a.call('GET', `/projects/${NIL_ID}`, undefined, {
    probe: { label: '管理者 GET /projects/{なし}（404）', expectUserId: adminUid },
  });
  await a.call(
    'POST',
    '/projects',
    { name: 'x', categoryId: NIL_ID },
    {
      csrf: false,
      probe: { label: '管理者 POST /projects（CSRF なし 403）', expectUserId: adminUid },
    },
  );
  await a.call('POST', '/projects', undefined, { raw: '{"name": ' });
  await a.call('POST', '/projects', { name: 12345 });
  await a.call('GET', `/tasks?cursor=${marker}&limit=abc`);
  await a.call('POST', '/tasks', { name: 'x'.repeat(100_000) });
  await a.call('GET', '/no-such-endpoint');
  // 5xx を起こしにいく入力（NUL 文字・極端な値など。DB・ORM の例外がログに入力値を出さないかを見る）
  const nulPw = note('パスワード', 'NUL を含む ID で送るパスワード', rnd('Nul-Pw-'));
  await a.call('POST', '/tasks', { projectId: NIL_ID, name: 'a\u0000b' });
  await a.call('POST', '/users', {
    loginId: `nul\u0000${rnd('')}`,
    displayName: 'ST04NUL',
    role: 'member',
    initialPassword: nulPw,
  });
  await a.call('POST', '/projects', { name: 'a\u0000b', categoryId: NIL_ID });
  // BUG-011：ログイン ID に NUL 文字を含めると 400（修正前は 500）。ログの error は 0 件（st04-userid.mjs で数える）
  const nulLogin = await c1.call(
    'POST',
    '/auth/login',
    { loginId: 'nul\u0000x', password: nulPw },
    { probe: { label: 'NUL を含むログイン ID（400。BUG-011）', expectUserId: null } },
  );
  log.push(`NUL を含むログイン ID の結果\t${nulLogin.status}`);
  expect(nulLogin.status).toBe(400);
  await a.call('GET', '/tasks?projectId=%00&q=%00');
  await a.call('GET', `/tasks?q=${'あ'.repeat(3000)}`);
  await a.call('PATCH', `/users/${NIL_ID}`, { version: 2147483648 });
  await a.call('PATCH', `/users/${NIL_ID}`, { version: 1e30 });
  await a.call('POST', '/auth/logout');

  // ---- 7. 回数制限（429）：意図して連打する
  pacing = false;
  const burst = await newClient('連打');
  for (let i = 0; i < 25; i++) {
    await burst.call('POST', '/auth/login', {
      loginId: rnd('burst-'),
      password: note('パスワード', `連打${i}`, rnd('Burst-Pw-')),
    });
  }
  pacing = true;
}

test('ST-04 エラーを起こす操作（ログイン失敗・パスワード変更・再認証・登録・CSV・不正な要求）', async () => {
  test.setTimeout(600_000);
  if (VALUES_FILE === undefined) return;
  assertValuesPath(VALUES_FILE);
  try {
    await scenario();
  } finally {
    // 途中で落ちても、そこまでに使った値を保存し、検索できるようにする（RVF-069）
    save();
  }
});
