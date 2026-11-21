/**
 * セキュリティ事象のログと CSV 出力の回数制限の結合試験（インクリメント7。SEC-003・SEC-006・SEC-098 ③・SEC-012・ADR-011 決定 5）。
 *  - 警報の元になる構造化ログ（securityEvent）が、実際の要求から出ること。ロックの管理者・一般の利用者の区別。
 *  - ログにパスワード・登録コード・ログイン ID の平文を出さないこと。
 *  - #58 の1分あたりの回数の制限（429）と、24時間のしきい値の警報（止めない）。
 * 実行：pnpm --filter @app/api test:db
 */
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRateLimiter } from '../auth/rate-limit.js';
import {
  createTestApp,
  call,
  createUser,
  login,
  uniqueSuffix,
  type TestApp,
} from '../test-support/db-app.js';
import { api, expectProblem, newAdmin, uniqueName, type Actor } from '../test-support/api.js';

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

/** これまでに出たログのうち、指定の securityEvent の行（JSON）。 */
function events(name: string, from = 0): Record<string, unknown>[] {
  return lines
    .slice(from)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((o) => o['securityEvent'] === name);
}

let t: TestApp;
let admin: Actor;

beforeAll(async () => {
  t = await createTestApp({
    logSink: sink,
    exportRateLimiter: createRateLimiter(), // 出力の上限だけを実際に数える（ほかの回数制限は掛けない）
    exportLimits: { perMinute: 3, maxConcurrent: 2, dailyCountAlarm: 2, dailyRowsAlarm: 1_000_000 },
  });
  admin = await newAdmin(t);
});

afterAll(async () => {
  await t.close();
});

const wrongPassword = 'Wrong-Passw0rd-1';

describe('ロックの警報（SEC-005・ADR-011 決定 5）', () => {
  it('管理者の ID が5回の失敗でロックされたら account_locked と admin_account_locked を出す', async () => {
    const adminUser = await createUser(t, { role: 'admin', enrolled: true });
    const from = lines.length;
    for (let i = 0; i < 5; i++) await login(t, adminUser, wrongPassword).catch(() => undefined);
    expect(events('account_locked', from)).toHaveLength(1);
    const adminLocks = events('admin_account_locked', from);
    expect(adminLocks).toHaveLength(1);
    expect(adminLocks[0]).toMatchObject({ userId: adminUser.id, role: 'admin' });
    // ロック中の試行は locked_attempt（接続元ごとの制限の手前の兆候）
    await login(t, adminUser, wrongPassword).catch(() => undefined);
    expect(events('locked_attempt', from).length).toBeGreaterThanOrEqual(1);
    // ログに、パスワード・ログイン ID の平文を出さない（SEC-013・SEC-019）
    const text = lines.slice(from).join('\n');
    expect(text).not.toContain(wrongPassword);
    expect(text).not.toContain(adminUser.loginId);
  });

  it('担当者の ID のロックは account_locked だけ（admin_account_locked は出さない）', async () => {
    const member = await createUser(t, { role: 'member' });
    const from = lines.length;
    for (let i = 0; i < 5; i++) await login(t, member, wrongPassword).catch(() => undefined);
    expect(events('account_locked', from)).toHaveLength(1);
    expect(events('admin_account_locked', from)).toHaveLength(0);
  });

  it('存在しない ID のロックも account_locked（管理者としては数えない）', async () => {
    const from = lines.length;
    const body = { loginId: `nobody-${Date.now()}`, password: wrongPassword };
    for (let i = 0; i < 5; i++) {
      await call(t, { method: 'POST', url: '/api/v1/auth/login', body });
    }
    expect(events('account_locked', from)).toHaveLength(1);
    expect(events('admin_account_locked', from)).toHaveLength(0);
    expect(lines.slice(from).join('\n')).not.toContain(body.loginId);
  });
});

describe('第二要素の誤り（パスワードは正しく第二要素だけ誤り。SEC-006）', () => {
  it('誤った確認コードは mfa_failure を出す（コードそのものは出さない）', async () => {
    const u = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, u);
    const from = lines.length;
    const code = '000000';
    const r = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/mfa/verify',
      sid: l.sid,
      csrf: l.csrf,
      body: { code },
    });
    expectProblem(r, 401, 'MFA_CODE_INVALID');
    const failures = events('mfa_failure', from);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ userId: u.id, role: 'admin' });
    expect(JSON.stringify(failures)).not.toContain(`"${code}"`);
  });
});

describe('管理者に関わる事象の通知の元（SEC-001・ADR-007）', () => {
  it('管理者を作ると admin_event（admin_created）と、監査ログの写し（audit）を出す。登録コード・パスワードは出さない', async () => {
    const from = lines.length;
    const initialPassword = 'Initial-Passw0rd-2026';
    const r = await api(t, 'POST', '/users', admin.l, {
      loginId: `adm-${uniqueSuffix()}`,
      displayName: uniqueName('管理者'),
      role: 'admin',
      initialPassword,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const found = events('admin_event', from);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ adminEvent: 'admin_created', targetUserId: r.body.id });
    const audits = lines
      .slice(from)
      .map((l) => JSON.parse(l) as { audit?: { action: string } })
      .filter((o) => o.audit !== undefined)
      .map((o) => o.audit?.action);
    expect(audits).toContain('user.create');
    expect(audits).toContain('security.admin_event');
    const text = lines.slice(from).join('\n');
    expect(text).not.toContain(initialPassword);
    expect(text).not.toContain(String(r.body.enrollmentCode));
  });
});

describe('#58 の回数の制限としきい値（SEC-098 ③・SEC-003・SEC-006）', () => {
  it('1分あたり3回まで。4回目は 429 RATE_LIMITED（Retry-After つき）で、rate_limited を出す。24時間のしきい値（2回）で csv_export_threshold', async () => {
    const exporter = await newAdmin(t);
    const from = lines.length;
    const get = () => api(t, 'GET', '/tasks/export', exporter.l);
    const first = await get();
    expect(first.status).toBe(200);
    expect(events('csv_export_threshold', from)).toHaveLength(0); // 1回目はしきい値の未満
    const second = await get();
    expect(second.status).toBe(200); // しきい値は止めない
    expect(events('csv_export_threshold', from)).toHaveLength(1);
    expect(events('csv_export_threshold', from)[0]).toMatchObject({
      userId: exporter.user.id,
      exportsLast24h: 2,
    });
    expect((await get()).status).toBe(200);
    const fourth = await get();
    expectProblem(fourth, 429, 'RATE_LIMITED');
    expect(Number(fourth.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(events('rate_limited', from)).toHaveLength(1);
    expect(events('csv_export', from)).toHaveLength(3); // 出力の事実（件数つき）
  });

  it('制限は利用者ごと（別の利用者は影響を受けない）', async () => {
    const a = await newAdmin(t);
    const b = await newAdmin(t);
    for (let i = 0; i < 3; i++)
      expect((await api(t, 'GET', '/tasks/export', a.l)).status).toBe(200);
    expectProblem(await api(t, 'GET', '/tasks/export', a.l), 429, 'RATE_LIMITED');
    expect((await api(t, 'GET', '/tasks/export', b.l)).status).toBe(200);
  });

  it('タスク全体でも同時 2 本まで：別々の利用者が一斉に送ると、超えた分は 429（メモリを使い切らせない。SEC-098 ②）', async () => {
    const users = await Promise.all(Array.from({ length: 6 }, () => newAdmin(t)));
    const results = await Promise.all(users.map((u) => api(t, 'GET', '/tasks/export', u.l)));
    const statuses = results.map((r) => r.status);
    expect(
      statuses.every((c) => c === 200 || c === 429),
      statuses.join(),
    ).toBe(true);
    expect(statuses.filter((c) => c === 200).length).toBeGreaterThanOrEqual(1);
    expect(statuses.filter((c) => c === 429).length).toBeGreaterThanOrEqual(1);
    // 終わったあとは、また実行できる
    expect((await api(t, 'GET', '/tasks/export', users[0]?.l ?? null)).status).toBe(200);
  });

  it('入力の誤り（400）・権限のない絞り込み（404）は、回数に数えない', async () => {
    const x = await newAdmin(t);
    for (let i = 0; i < 5; i++) {
      expect((await api(t, 'GET', '/tasks/export?limit=1', x.l)).status).toBe(400);
    }
    expect((await api(t, 'GET', '/tasks/export', x.l)).status).toBe(200);
  });
});
