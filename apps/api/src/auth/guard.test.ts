/**
 * 認証・認可の入口（guard.ts）のうち、DB を使わない判定の試験：宣言のないルートの拒否、回数制限が最初に効くこと、
 * Origin の検査（ログイン）、セッションなしの 401。セッションの有効性・状態・CSRF・権限・再認証は、DB の結合試験
 * （routes/*.db.test.ts）で確かめる。
 */
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { PROBLEM_CONTENT_TYPE } from '@app/shared';
import { AppError } from '../http/app-error.js';
import { toProblem } from '../http/problem.js';
import type { PrismaClient } from '../db/client.js';
import { testConfig } from '../test-support/config.js';
import { registerAuthGuard, type RoutePolicy } from './guard.js';
import { createRateLimiter } from './rate-limit.js';
import type { AuthServices } from './services.js';

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

/** DB には触れない部品で、ガードだけを載せた最小のアプリ。 */
function makeApp(limiter = createRateLimiter()): FastifyInstance {
  const app = Fastify();
  const services = {
    config: testConfig(),
    logger: { warn: () => undefined },
    // セッションを読みに行く前に判定が終わる試験だけ。呼ばれたら失敗させる。
    prisma: new Proxy(
      {},
      { get: () => () => Promise.reject(new Error('DB は使わないはず')) },
    ) as PrismaClient,
    rateLimiter: limiter,
    now: () => new Date(),
  } as unknown as AuthServices;
  app.setErrorHandler((err, req, reply) => {
    const p = toProblem(err, { requestId: req.id, instance: req.url });
    return reply.code(p.status).header('content-type', PROBLEM_CONTENT_TYPE).send(p.body);
  });
  void app.register((scope, _opts, done) => {
    registerAuthGuard(scope, services);
    scope.get('/api/v1/nopolicy', () => ({ ok: true }));
    const route = (method: 'get' | 'post', path: string, policy: RoutePolicy) => {
      scope[method](path, { config: { policy } }, () => ({ ok: true }));
    };
    route('post', '/api/v1/auth/login', { mode: 'public' });
    route('get', '/api/v1/needs-session', { mode: 'session' });
    route('post', '/api/v1/needs-session', { mode: 'session' });
    done();
  });
  apps.push(app);
  return app;
}

const H = { host: 'app.test' };

const codeOf = (res: { json: () => unknown }): string => (res.json() as { code: string }).code;

describe('認証・認可の入口（DB なしで判定できる部分）', () => {
  it('policy を宣言していないルートは 403 FORBIDDEN（既定は拒否）', async () => {
    const res = await makeApp().inject({ method: 'GET', url: '/api/v1/nopolicy', headers: H });
    expect(res.statusCode).toBe(403);
    expect(codeOf(res)).toBe('FORBIDDEN');
  });

  it('public（ログイン）：Origin も Sec-Fetch-Site もなければ 403 CSRF_TOKEN_INVALID、同一オリジンなら通る', async () => {
    const app = makeApp();
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: H,
      payload: {},
    });
    expect(bad.statusCode).toBe(403);
    expect(codeOf(bad)).toBe('CSRF_TOKEN_INVALID');
    const cross = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { ...H, origin: 'http://evil.test' },
      payload: {},
    });
    expect(codeOf(cross)).toBe('CSRF_TOKEN_INVALID');
    const ok = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { ...H, origin: 'http://app.test' },
      payload: {},
    });
    expect(ok.statusCode).toBe(200);
  });

  it('session：Cookie がなければ（DB を読まずに）401 UNAUTHENTICATED。形式違いの Cookie も同じ', async () => {
    const app = makeApp();
    for (const cookie of [undefined, '__Host-sid=short', 'other=1']) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/needs-session',
        headers: { ...H, ...(cookie === undefined ? {} : { cookie }) },
      });
      expect(res.statusCode, String(cookie)).toBe(401);
      expect(codeOf(res)).toBe('UNAUTHENTICATED');
      expect(res.headers['content-type']).toContain('application/problem+json');
    }
    // 変更系でも、認証の判定が CSRF より先（API 2.8 の順序）
    const post = await app.inject({
      method: 'POST',
      url: '/api/v1/needs-session',
      headers: H,
      payload: {},
    });
    expect(post.statusCode).toBe(401);
  });

  it('回数制限が最初に効く（セッション・Origin の判定の前）：上限を超えたら 429 と Retry-After', async () => {
    const app = makeApp(createRateLimiter());
    let last = 0;
    let retry = 0;
    for (let i = 0; i < 21; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: H,
        remoteAddress: '10.0.0.1',
        payload: {},
      });
      last = res.statusCode;
      retry = res.json<{ retryAfterSeconds?: number }>().retryAfterSeconds ?? 0;
    }
    expect(last).toBe(429);
    expect(retry).toBeGreaterThanOrEqual(1);
  });

  it('回数制限のエラーは AppError(RATE_LIMITED)', () => {
    const limiter = createRateLimiter();
    for (let i = 0; i < 2; i++) limiter.hit('k', 2);
    expect(() => limiter.hit('k', 2)).toThrow(AppError);
  });
});
