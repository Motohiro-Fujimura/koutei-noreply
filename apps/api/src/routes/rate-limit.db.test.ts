/**
 * 接続元ごとの回数制限（API 2.1、SEC-004・SEC-005）のルート試験。実際の制限（メモリ上の固定窓）を有効にして呼ぶ。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRateLimiter } from '../auth/rate-limit.js';
import {
  call,
  createTestApp,
  createUser,
  uniqueSuffix,
  type TestApp,
} from '../test-support/db-app.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ rateLimiter: createRateLimiter() });
});
afterAll(async () => {
  await t.close();
});

const LOGIN = '/api/v1/auth/login';
const unknownLogin = (ip: string) =>
  call(t, {
    method: 'POST',
    url: LOGIN,
    ip,
    body: { loginId: `nobody-${uniqueSuffix()}`, password: 'x' },
  });

describe('試行回数の制限', () => {
  it('ログイン系は1分あたり20回まで。21回目は 429 RATE_LIMITED（Retry-After）。別の接続元は影響を受けない', async () => {
    const ip = '10.9.0.1';
    for (let i = 0; i < 20; i++) expect((await unknownLogin(ip)).status).toBe(401);
    const over = await unknownLogin(ip);
    expect(over.status).toBe(429);
    expect(over.headers['content-type']).toContain('application/problem+json');
    expect(over.body.code).toBe('RATE_LIMITED');
    expect(Number(over.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(Number(over.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect(over.body.retryAfterSeconds).toBe(Number(over.headers['retry-after']));
    expect((await unknownLogin('10.9.0.2')).status).toBe(401);
  });

  it('ログイン系以外は別に数える（ログイン系の上限に達しても GET /auth/session は 401 で応答する）', async () => {
    const ip = '10.9.0.3';
    for (let i = 0; i < 21; i++) await unknownLogin(ip);
    const r = await call(t, { method: 'GET', url: '/api/v1/auth/session', ip });
    expect(r.status).toBe(401);
  });

  it('ロック中の ID への試行は、接続元ごとにさらに絞る（1分に3回まで。SEC-005）', async () => {
    const u = await createUser(t);
    // ロックするための失敗は、複数の接続元から分けて送る（1つの接続元の上限に当たらないように）
    for (let i = 0; i < 5; i++) {
      await call(t, {
        method: 'POST',
        url: LOGIN,
        ip: `10.9.1.${i + 1}`,
        body: { loginId: u.loginId, password: 'Wrong-Passw0rd-1' },
      });
    }
    const ip = '10.9.2.1';
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await call(t, {
        method: 'POST',
        url: LOGIN,
        ip,
        body: { loginId: u.loginId, password: u.password },
      });
      codes.push(r.body.code);
    }
    expect(codes).toEqual([
      'ACCOUNT_LOCKED',
      'ACCOUNT_LOCKED',
      'ACCOUNT_LOCKED',
      'RATE_LIMITED',
      'RATE_LIMITED',
    ]);
    // 別の接続元は、ロックの応答を受ける（自分の番までは絞られない）
    const other = await call(t, {
      method: 'POST',
      url: LOGIN,
      ip: '10.9.2.2',
      body: { loginId: u.loginId, password: u.password },
    });
    expect(other.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('接続元 IP は X-Forwarded-For の右端の値（信頼するホップ数 1。SEC-004）：左側を偽装しても別の接続元にならない', async () => {
    const ip = '10.9.0.9';
    const send = (xff: string) =>
      call(t, {
        method: 'POST',
        url: LOGIN,
        ip,
        headers: { 'x-forwarded-for': xff },
        body: { loginId: `nobody-${uniqueSuffix()}`, password: 'x' },
      });
    // 右端が同じ（ALB が付けた値）なら、左側を変えても同じ接続元として数える
    for (let i = 0; i < 20; i++) expect((await send(`1.1.1.${i}, 203.0.113.7`)).status).toBe(401);
    expect((await send('9.9.9.9, 203.0.113.7')).status).toBe(429);
    // 右端が違う接続元は別に数える
    expect((await send('9.9.9.9, 203.0.113.8')).status).toBe(401);
  });
});

describe('SEC-052：パーセントエンコードしたパスでも、回数制限・保守モード・no-store が掛かる', () => {
  it('/api/v1/auth/%6Cogin と /api/v1/%61uth/mfa/verify は、ログイン系の制限（1分20回）の対象', async () => {
    const ip = '10.9.3.1';
    for (let i = 0; i < 10; i++) {
      const r = await call(t, {
        method: 'POST',
        url: '/api/v1/auth/%6Cogin',
        ip,
        body: { loginId: `nobody-${uniqueSuffix()}`, password: 'x' },
      });
      expect(r.status).toBe(401);
    }
    for (let i = 0; i < 10; i++) {
      await call(t, { method: 'POST', url: '/api/v1/%61uth/mfa/verify', ip, body: { code: '1' } });
    }
    // 20回で上限。普通のパスで送った21回目も、エンコードのパスの分を合算して 429
    const over = await unknownLogin(ip);
    expect(over.status).toBe(429);
    expect(over.body.code).toBe('RATE_LIMITED');
    const encodedOver = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/%6Cogin',
      ip,
      body: { loginId: 'x', password: 'x' },
    });
    expect(encodedOver.status).toBe(429);
  });

  it('エンコードしたパスの応答にも no-store が付く', async () => {
    const r = await call(t, { method: 'GET', url: '/%61pi/v1/auth/session', ip: '10.9.3.2' });
    expect(r.status).toBe(401);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-api-version']).toBe('1');
  });

  it('保守モードでも、エンコードしたパスで書き込み系の API に入れない', async () => {
    const m = await createTestApp({ configOverrides: { MAINTENANCE_MODE: 'true' } });
    try {
      for (const url of ['/api/v1/auth/%6Cogin', '/%61pi/v1/auth/login', '/api/%76%31/users']) {
        const r = await call(m, { method: 'POST', url, body: { loginId: 'x', password: 'x' } });
        expect(r.status, url).toBe(503);
        expect(r.body.code).toBe('MAINTENANCE');
      }
    } finally {
      await m.close();
    }
  });
});
