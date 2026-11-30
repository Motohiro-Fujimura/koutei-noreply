import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import {
  ERROR_CODES,
  PROBLEM_CONTENT_TYPE,
  problemDetailsSchema,
  requiredText,
  statusOf,
  type ErrorCode,
} from '@app/shared';
import { buildApp } from './app.js';
import type { Config } from './config.js';
import { AppError } from './http/app-error.js';
import { parseInput } from './http/parse-input.js';
import { createLogger } from './logger.js';
import { testConfig } from './test-support/config.js';

const baseConfig: Config = testConfig({ LOG_LEVEL: 'info' });

function logSink() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _e, cb) {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  return { stream, text: () => lines.join('') };
}

const apps: FastifyInstance[] = [];
function makeApp(opts: { config?: Partial<Config>; checkDb?: () => Promise<void> } = {}) {
  const sink = logSink();
  const config = { ...baseConfig, ...opts.config };
  const app = buildApp({
    config,
    logger: createLogger(config, sink.stream),
    checkDb: opts.checkDb ?? (() => Promise.resolve()),
  });
  apps.push(app);
  return { app, sink };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

/** テスト用のルートを足す。 */
async function withRoutes(app: FastifyInstance, add: (a: FastifyInstance) => void) {
  await app.register(
    (scoped, _o, done) => {
      add(scoped);
      done();
    },
    { prefix: '/api/v1' },
  );
}

function problem(res: { body: string }) {
  return problemDetailsSchema.parse(JSON.parse(res.body));
}

describe('共通ヘッダー（API 2.1）', () => {
  it('/api/ の応答に no-store・X-Api-Version・X-Request-Id を付ける', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/unknown' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-api-version']).toBe('1');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('クライアントが送った X-Request-Id は採用せず、サーバーが生成する', async () => {
    const { app } = makeApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/unknown',
      headers: { 'x-request-id': 'attacker-controlled' },
    });
    expect(res.headers['x-request-id']).not.toBe('attacker-controlled');
  });

  it('エラー本文の requestId はヘッダーの X-Request-Id と同じ', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/unknown' });
    expect(problem(res).requestId).toBe(res.headers['x-request-id']);
  });
});

describe('共通ヘッダー：パーセントエンコードしたパス（SEC-052）', () => {
  it('エンコードした /api/ でも no-store・X-Api-Version を付ける（未知のパスも、登録済みのルートも）', async () => {
    const { app } = makeApp();
    await withRoutes(app, (a) => a.get('/ping', () => ({ ok: true })));
    for (const url of ['/%61pi/v1/nothing', '/api/%76%31/nothing', '/api/v1/%70ing']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.headers['cache-control'], url).toBe('no-store');
      expect(res.headers['x-api-version'], url).toBe('1');
    }
  });
});

describe('エラー形式 RFC 9457（ADR-009）', () => {
  it('未知のパスは 404 NOT_FOUND の problem+json', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/nothing?secret=1' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toBe(PROBLEM_CONTENT_TYPE);
    const p = problem(res);
    expect(p).toMatchObject({
      type: '/problems/not-found',
      status: 404,
      code: 'NOT_FOUND',
      // クエリ文字列は instance に含めない。
      instance: '/api/v1/nothing',
    });
  });

  it('AppError は code から状態コードと題が決まり、拡張メンバーを返す', async () => {
    const { app } = makeApp();
    await withRoutes(app, (a) =>
      a.get('/conflict', () => {
        throw new AppError('VERSION_CONFLICT', {
          detail: '山田さんが先に更新しています。',
          conflict: { resource: 'task', currentVersion: 6 },
        });
      }),
    );
    const res = await app.inject({ method: 'GET', url: '/api/v1/conflict' });
    expect(res.statusCode).toBe(409);
    expect(problem(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      detail: '山田さんが先に更新しています。',
      conflict: { resource: 'task', currentVersion: 6 },
    });
  });

  it('予約済みのキーは拡張メンバーで上書きできない', async () => {
    const { app } = makeApp();
    await withRoutes(app, (a) =>
      a.get('/ext', () => {
        throw new AppError('PROCESS_HAS_TASKS', {
          extensions: { taskCount: 3, status: 200, code: 'X' },
        });
      }),
    );
    const res = await app.inject({ method: 'GET', url: '/api/v1/ext' });
    const body = JSON.parse(res.body) as Record<string, unknown>;
    expect(res.statusCode).toBe(409);
    expect(body).toMatchObject({ taskCount: 3, status: 409, code: 'PROCESS_HAS_TASKS' });
  });

  it('入力の検査（parseInput）の違反は 400 VALIDATION_FAILED で、項目ごとの errors を返す', async () => {
    const { app } = makeApp();
    const schema = z.strictObject({ name: requiredText({ max: 100 }), version: z.number().int() });
    await withRoutes(app, (a) =>
      a.post('/things', (req) => {
        parseInput(schema, req.body);
        return { ok: true };
      }),
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      payload: { name: 'a'.repeat(101), extra: 1 },
    });
    expect(res.statusCode).toBe(400);
    const p = problem(res);
    expect(p.code).toBe('VALIDATION_FAILED');
    expect(p.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'name', code: 'TOO_LONG' }),
        expect.objectContaining({ field: 'version', code: 'REQUIRED' }),
        expect.objectContaining({ field: 'extra', code: 'UNKNOWN_FIELD' }),
      ]),
    );
    expect(p.detail).toBe('3 件の項目を確認してください。');
  });

  it('JSON として読めない本文は 400 MALFORMED_REQUEST（構文エラーの詳細は返さない）', async () => {
    const { app } = makeApp();
    await withRoutes(app, (a) => a.post('/things', () => ({ ok: true })));
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      headers: { 'content-type': 'application/json' },
      payload: '{"name": ',
    });
    expect(res.statusCode).toBe(400);
    expect(problem(res).code).toBe('MALFORMED_REQUEST');
    expect(res.body).not.toMatch(/Unexpected|position|JSON\.parse/i);
  });

  it('JSON 以外の Content-Type は 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    const { app } = makeApp();
    await withRoutes(app, (a) => a.post('/things', () => ({ ok: true })));
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      headers: { 'content-type': 'text/plain' },
      payload: 'hello',
    });
    expect(res.statusCode).toBe(415);
    expect(problem(res).code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('本文が上限（1MB）を超えると 413 PAYLOAD_TOO_LARGE（FILE_TOO_LARGE は CSV 専用）', async () => {
    const { app } = makeApp();
    await withRoutes(app, (a) => a.post('/things', () => ({ ok: true })));
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/things',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ memo: 'x'.repeat(1024 * 1024 + 1) }),
    });
    expect(res.statusCode).toBe(413);
    expect(problem(res).code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('生の ZodError（サーバー内部の検査の失敗）は 400 にせず 500 として扱う（RV0-010）', async () => {
    const { app } = makeApp();
    await withRoutes(app, (a) =>
      a.get('/internal-zod', () => {
        z.object({ dbValue: z.number() }).parse({ dbValue: 'x' });
      }),
    );
    const res = await app.inject({ method: 'GET', url: '/api/v1/internal-zod' });
    expect(res.statusCode).toBe(500);
    expect(problem(res).code).toBe('INTERNAL_ERROR');
    expect(res.body).not.toContain('dbValue');
  });

  it('想定外のエラーは 500 INTERNAL_ERROR で、内部情報を返さずログにだけ残す', async () => {
    const { app, sink } = makeApp();
    await withRoutes(app, (a) =>
      a.get('/boom', () => {
        throw new Error('SELECT * FROM users WHERE password = C:\\secret\\path.ts');
      }),
    );
    const res = await app.inject({ method: 'GET', url: '/api/v1/boom' });
    expect(res.statusCode).toBe(500);
    const p = problem(res);
    expect(p.code).toBe('INTERNAL_ERROR');
    expect(res.body).not.toMatch(/SELECT|secret|path\.ts|at \w+/);
    expect(p.detail).toContain('要求 ID');
    // 原因はログに残る（要求 ID で突き合わせられる）。
    expect(sink.text()).toContain('SELECT * FROM users');
    expect(sink.text()).toContain(p.requestId);
  });

  it('SERVICE_BUSY は Retry-After を付ける（ADR-005）', async () => {
    const { app } = makeApp();
    await withRoutes(app, (a) =>
      a.get('/busy', () => {
        throw new AppError('SERVICE_BUSY', { retryAfterSeconds: 2 });
      }),
    );
    const res = await app.inject({ method: 'GET', url: '/api/v1/busy' });
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('2');
    expect(problem(res).retryAfterSeconds).toBe(2);
  });

  it.each(ERROR_CODES)(
    'AppError(%s) は設計どおりの状態コードで応答する',
    async (code: ErrorCode) => {
      const { app } = makeApp();
      await withRoutes(app, (a) =>
        a.get('/e', () => {
          throw new AppError(code);
        }),
      );
      const res = await app.inject({ method: 'GET', url: '/api/v1/e' });
      expect(res.statusCode).toBe(statusOf(code));
      expect(problem(res).code).toBe(code);
    },
  );
});

describe('保守モード（API 2.1）', () => {
  it('/api/v1 の全 API が 503 MAINTENANCE（Retry-After 付き）。/healthz は除く', async () => {
    const { app } = makeApp({ config: { maintenanceMode: true } });
    const api = await app.inject({ method: 'GET', url: '/api/v1/tasks' });
    expect(api.statusCode).toBe(503);
    expect(problem(api).code).toBe('MAINTENANCE');
    expect(api.headers['retry-after']).toBeDefined();
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
  });

  it('パーセントエンコードしたパスでも保守モードを外せない（SEC-052）', async () => {
    const { app } = makeApp({ config: { maintenanceMode: true } });
    for (const url of ['/%61pi/v1/tasks', '/api/%76%31/tasks', '/api/v1/%74asks']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(503);
      expect(problem(res).code).toBe('MAINTENANCE');
    }
  });

  it('保守中でも、登録済みのルートは エンコードしたパスで入れない（実際に当たるルートで判定する）', async () => {
    const { app } = makeApp({ config: { maintenanceMode: true } });
    await withRoutes(app, (a) => a.get('/ping', () => ({ ok: true })));
    const res = await app.inject({ method: 'GET', url: '/api/v1/%70ing' });
    expect(res.statusCode).toBe(503);
  });

  it('GET /api/v1/notices/active は保守中でも応答できる（404 は未実装のため）', async () => {
    const { app } = makeApp({ config: { maintenanceMode: true } });
    const res = await app.inject({ method: 'GET', url: '/api/v1/notices/active' });
    expect(problem(res).code).toBe('NOT_FOUND');
  });
});

describe('GET /healthz（API 2.1）', () => {
  it('DB に接続できれば 200 {"status":"ok"}', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('DB に接続できなければ 503。接続エラーの内容は返さない', async () => {
    const { app } = makeApp({
      checkDb: () =>
        Promise.reject(new Error('password authentication failed for user "app_user"')),
    });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable' });
    expect(res.body).not.toContain('password');
  });

  it('DB の応答がなくても 2 秒で打ち切って 503', async () => {
    const { app } = makeApp({ checkDb: () => new Promise<void>(() => undefined) });
    const started = Date.now();
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(503);
    expect(Date.now() - started).toBeLessThan(4000);
  }, 10_000);
});

describe('接続元 IP（SEC-004）', () => {
  async function ipOf(headers: Record<string, string>, hops = 1) {
    const { app } = makeApp({ config: { trustProxyHops: hops } });
    await withRoutes(app, (a) => a.get('/ip', (req) => ({ ip: req.ip })));
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/ip',
      remoteAddress: '10.0.0.5',
      headers,
    });
    return res.json<{ ip: string }>().ip;
  }

  it('信頼するのは 1 ホップだけ。偽装した X-Forwarded-For の左側は使わない', async () => {
    // クライアントが 1.1.1.1 と偽装し、ALB が実際の接続元 203.0.113.9 を右端に付け足した状態。
    expect(await ipOf({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9' })).toBe('203.0.113.9');
  });

  it('ホップ数 0 なら X-Forwarded-For を信用せず、直接の接続元を使う', async () => {
    expect(await ipOf({ 'x-forwarded-for': '1.1.1.1' }, 0)).toBe('10.0.0.5');
  });
});

describe('エラーのログの利用者 ID（BUG-013・NFR-013）', () => {
  const USER_ID = '11111111-2222-3333-4444-555555555555';

  function rows(text: string): Record<string, unknown>[] {
    return text
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  }

  async function setup() {
    const { app, sink } = makeApp();
    await withRoutes(app, (a) => {
      // ガードの代わりに、認証済みの印だけを付ける（ガードの結合は *.db.test.ts で確かめる）。
      a.get('/authed-4xx', (req) => {
        req.logUserId = USER_ID;
        throw new AppError('FORBIDDEN');
      });
      a.get('/authed-5xx', (req) => {
        req.logUserId = USER_ID;
        throw new Error('boom');
      });
      a.get('/anon-4xx', () => {
        throw new AppError('FORBIDDEN');
      });
    });
    return { app, sink };
  }

  it('認証済みの 4xx（request rejected）に userId が出る。Cookie・CSRF ヘッダーの値は出ない', async () => {
    const { app, sink } = await setup();
    await app.inject({
      method: 'GET',
      url: '/api/v1/authed-4xx',
      headers: { cookie: '__Host-sid=SECRETSID', 'x-csrf-token': 'SECRETCSRF' },
    });
    const row = rows(sink.text()).find((r) => r['msg'] === 'request rejected');
    expect(row).toMatchObject({ userId: USER_ID, errorCode: 'FORBIDDEN', status: 403 });
    expect(sink.text()).not.toContain('SECRETSID');
    expect(sink.text()).not.toContain('SECRETCSRF');
  });

  it('認証済みの 5xx（unexpected error）にも userId が出る', async () => {
    const { app, sink } = await setup();
    const res = await app.inject({ method: 'GET', url: '/api/v1/authed-5xx' });
    expect(res.statusCode).toBe(500);
    const row = rows(sink.text()).find((r) => r['msg'] === 'unexpected error');
    expect(row).toMatchObject({ userId: USER_ID });
  });

  it('未認証の 4xx には userId を出さない', async () => {
    const { app, sink } = await setup();
    await app.inject({ method: 'GET', url: '/api/v1/anon-4xx' });
    const row = rows(sink.text()).find((r) => r['msg'] === 'request rejected');
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty('userId');
  });
});
