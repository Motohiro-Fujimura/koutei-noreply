import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { CONTENT_SECURITY_POLICY } from '@app/shared';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { testConfig } from '../test-support/config.js';
import { HSTS_VALUE } from './security-headers.js';
import { cacheControlFor, wantsSpaFallback } from './web-static.js';

const INDEX_HTML =
  '<!doctype html><html><head><meta name="build-id" content="b1"></head><body><div id="root"></div></body></html>';
const PURPOSE_TXT = '目的の説明';
const NOTICES_TXT = 'Third-party notices';
const JS = 'console.log("app");';

let dist: string;
beforeAll(() => {
  dist = mkdtempSync(path.join(tmpdir(), 'web-dist-'));
  mkdirSync(path.join(dist, 'assets'));
  writeFileSync(path.join(dist, 'index.html'), INDEX_HTML);
  writeFileSync(path.join(dist, 'assets', 'index-Bxyl9PnN.js'), JS);
  writeFileSync(path.join(dist, 'assets', 'index-Bxyl9PnN.js.map'), '{}');
  writeFileSync(path.join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(path.join(dist, '.secret'), 'x');
  writeFileSync(path.join(dist, 'purpose.txt'), PURPOSE_TXT);
  writeFileSync(path.join(dist, 'third-party-notices.txt'), NOTICES_TXT);
});
afterAll(() => {
  rmSync(dist, { recursive: true, force: true });
});

const apps: FastifyInstance[] = [];
function makeApp(env: Record<string, string> = {}, distDir: string | null = dist): FastifyInstance {
  const config = testConfig({ ...(distDir === null ? {} : { WEB_DIST_DIR: distDir }), ...env });
  const app = buildApp({
    config,
    logger: createLogger(config),
    checkDb: () => Promise.resolve(),
  });
  apps.push(app);
  return app;
}
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

const HTML_ACCEPT = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };

function expectSecurityHeaders(h: Record<string, unknown>, production = false): void {
  expect(h['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
  expect(h['x-frame-options']).toBe('DENY');
  expect(h['referrer-policy']).toBe('no-referrer');
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['permissions-policy']).toBeDefined();
  expect(h['strict-transport-security']).toBe(production ? HSTS_VALUE : undefined);
}

describe('画面の配信（RV6-004・SEC-115）', () => {
  it('/ と /index.html は index.html。no-cache で、CSP などのヘッダーが付く', async () => {
    const app = makeApp();
    for (const url of ['/', '/index.html']) {
      const res = await app.inject({ method: 'GET', url, headers: HTML_ACCEPT });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toBe(INDEX_HTML);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['cache-control']).toBe('no-cache');
      expectSecurityHeaders(res.headers);
    }
  });

  it('ハッシュ付きの資産は 1 年・immutable。CSP などのヘッダーが付く。非ハッシュのファイルは no-cache', async () => {
    const app = makeApp();
    const js = await app.inject({ method: 'GET', url: '/assets/index-Bxyl9PnN.js' });
    expect(js.statusCode).toBe(200);
    expect(js.body).toBe(JS);
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(js.headers['content-type']).toMatch(/javascript/);
    expectSecurityHeaders(js.headers);
    const icon = await app.inject({ method: 'GET', url: '/favicon.svg' });
    expect(icon.statusCode).toBe(200);
    expect(icon.headers['cache-control']).toBe('no-cache');
  });

  it('本番では HTML・資産にも HSTS が付く。CSP_REPORT_ONLY なら報告だけのヘッダー', async () => {
    const prod = makeApp({
      NODE_ENV: 'production',
      PWNED_PASSWORDS_ENABLED: 'true',
      BUILD_ID: 'b1',
    });
    const res = await prod.inject({ method: 'GET', url: '/', headers: HTML_ACCEPT });
    expectSecurityHeaders(res.headers, true);
    const ro = makeApp({ CSP_REPORT_ONLY: 'true' });
    const r2 = await ro.inject({ method: 'GET', url: '/assets/index-Bxyl9PnN.js' });
    expect(r2.headers['content-security-policy-report-only']).toBe(CONTENT_SECURITY_POLICY);
    expect(r2.headers['content-security-policy']).toBeUndefined();
  });

  it('HEAD でも同じヘッダー。本文はない', async () => {
    const app = makeApp();
    const res = await app.inject({ method: 'HEAD', url: '/assets/index-Bxyl9PnN.js' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('SPA のフォールバック：/api 以外で HTML を求める未知のパスは index.html（200・no-cache・CSP 付き）', async () => {
    const app = makeApp();
    for (const url of ['/projects/abc/tasks', '/login', '/a/b/c?x=1']) {
      const res = await app.inject({ method: 'GET', url, headers: HTML_ACCEPT });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toBe(INDEX_HTML);
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['content-type']).toContain('text/html');
      expectSecurityHeaders(res.headers);
    }
    const head = await app.inject({ method: 'HEAD', url: '/login', headers: HTML_ACCEPT });
    expect(head.statusCode).toBe(200);
  });

  it('フォールバックにならないもの：/api 以下・HTML を求めない・GET と HEAD 以外は、従来どおり 404 の問題詳細', async () => {
    const app = makeApp();
    const api = await app.inject({ method: 'GET', url: '/api/v1/unknown', headers: HTML_ACCEPT });
    expect(api.statusCode).toBe(404);
    expect(api.headers['content-type']).toContain('application/problem+json');
    expect(api.headers['cache-control']).toBe('no-store');
    expectSecurityHeaders(api.headers);
    const api2 = await app.inject({ method: 'GET', url: '/api', headers: HTML_ACCEPT });
    expect(api2.statusCode).toBe(404);
    const encoded = await app.inject({
      method: 'GET',
      url: '/api/v1/%75nknown',
      headers: HTML_ACCEPT,
    });
    expect(encoded.statusCode).toBe(404);
    expect(encoded.headers['content-type']).toContain('application/problem+json');
    const json = await app.inject({
      method: 'GET',
      url: '/some/page',
      headers: { accept: 'application/json' },
    });
    expect(json.statusCode).toBe(404);
    expect(json.headers['content-type']).toContain('application/problem+json');
    const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing-abcdefgh.js' });
    expect(missingAsset.statusCode).toBe(404);
    const post = await app.inject({ method: 'POST', url: '/login', headers: HTML_ACCEPT });
    expect(post.statusCode).toBe(404);
    expect(post.headers['content-type']).toContain('application/problem+json');
  });

  it('配る対象は dist の一覧のファイルだけ：ドットのファイル・ソースマップ・dist の外は配らない', async () => {
    const app = makeApp();
    const targets = [
      '/.secret',
      '/assets/index-Bxyl9PnN.js.map',
      '/assets/../../etc/passwd',
      '/..%2f..%2fetc%2fpasswd',
      '/%2e%2e/package.json',
    ];
    for (const url of targets) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain('root:');
      expect(res.body, url).not.toContain('"x"');
    }
    const dot = await app.inject({ method: 'GET', url: '/.secret' });
    expect(dot.body).not.toBe('x');
  });

  it('WEB_DIST_DIR を指定しなければ画面は配らない（/ は 404）', async () => {
    const app = makeApp({}, null);
    const res = await app.inject({ method: 'GET', url: '/', headers: HTML_ACCEPT });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('保守中でも画面の HTML は配る（/api/v1 だけが 503）', async () => {
    const app = makeApp({ MAINTENANCE_MODE: 'true' });
    const page = await app.inject({ method: 'GET', url: '/', headers: HTML_ACCEPT });
    expect(page.statusCode).toBe(200);
    const api = await app.inject({ method: 'GET', url: '/api/v1/projects' });
    expect(api.statusCode).toBe(503);
  });

  it('dist がない・index.html がないときは起動時に例外（設定の誤りに気づく）', () => {
    const missing = path.join(dist, 'no-such-dir');
    expect(() => makeApp({}, missing)).toThrow('WEB_DIST_DIR');
    const empty = mkdtempSync(path.join(tmpdir(), 'web-empty-'));
    try {
      expect(() => makeApp({}, empty)).toThrow('WEB_DIST_DIR');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('認証なしの .txt の配信（SEC-160・設計 5.1.1 ④）', () => {
  const files = [
    ['/purpose.txt', PURPOSE_TXT],
    ['/third-party-notices.txt', NOTICES_TXT],
  ] as const;

  function expectTxtHeaders(h: Record<string, unknown>): void {
    expect(h['content-type']).toBe('text/plain; charset=utf-8');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(String(h['cache-control'])).toContain('no-cache');
    expectSecurityHeaders(h);
  }

  it.each(files)(
    '%s：GET・HEAD は 200・text/plain; charset=utf-8・nosniff・no-cache',
    async (url, body) => {
      const app = makeApp();
      const get = await app.inject({ method: 'GET', url });
      expect(get.statusCode).toBe(200);
      expect(get.body).toBe(body);
      expectTxtHeaders(get.headers);
      const head = await app.inject({ method: 'HEAD', url });
      expect(head.statusCode).toBe(200);
      expect(head.body).toBe('');
      expectTxtHeaders(head.headers);
    },
  );

  it.each(files)(
    '%s：Accept: text/html でも index.html にならず text/plain（フォールバックより前）',
    async (url, body) => {
      const app = makeApp();
      for (const method of ['GET', 'HEAD'] as const) {
        const res = await app.inject({ method, url, headers: HTML_ACCEPT });
        expect(res.statusCode, method).toBe(200);
        expect(res.body, method).toBe(method === 'GET' ? body : '');
        expectTxtHeaders(res.headers);
      }
    },
  );

  it.each(files)('%s：大文字・dist の外・パスの細工は配らない（404）', async (url) => {
    const app = makeApp();
    const bad = [
      url.toUpperCase(),
      `${url}/..%2fpackage.json`,
      `/..%2f${url.slice(1)}`,
      `${url}%00.html`,
    ];
    for (const u of bad) {
      const res = await app.inject({ method: 'GET', url: u });
      expect(res.statusCode, u).toBe(404);
      expect(res.headers['content-type'], u).toContain('application/problem+json');
    }
  });
});

describe('cacheControlFor', () => {
  it('assets の下のハッシュ付きだけ長期。それ以外は no-cache', () => {
    expect(cacheControlFor('assets/index-Bxyl9PnN.js')).toContain('immutable');
    expect(cacheControlFor('assets/index-DeB0eH5Q.css')).toContain('immutable');
    expect(cacheControlFor('assets/fonts/inter-AbCdEf12.woff2')).toContain('immutable');
    expect(cacheControlFor(['assets', 'index-Bxyl9PnN.js'].join(path.sep))).toContain('immutable');
    expect(cacheControlFor('index.html')).toBe('no-cache');
    expect(cacheControlFor('assets/index.js')).toBe('no-cache'); // ハッシュなし
    expect(cacheControlFor('favicon.svg')).toBe('no-cache');
    expect(cacheControlFor('other/index-Bxyl9PnN.js')).toBe('no-cache'); // assets の外
  });
});

describe('wantsSpaFallback', () => {
  const req = (method: string, url: string, accept?: string) =>
    ({
      method,
      url,
      headers: accept === undefined ? {} : { accept },
      routeOptions: {},
    }) as unknown as Parameters<typeof wantsSpaFallback>[0];
  it('GET・HEAD で HTML を求める、/api 以外のパスだけ', () => {
    expect(wantsSpaFallback(req('GET', '/x', 'text/html'))).toBe(true);
    expect(wantsSpaFallback(req('HEAD', '/x', 'text/html,*/*'))).toBe(true);
    expect(wantsSpaFallback(req('GET', '/x', '*/*'))).toBe(false);
    expect(wantsSpaFallback(req('GET', '/x'))).toBe(false);
    expect(wantsSpaFallback(req('POST', '/x', 'text/html'))).toBe(false);
    expect(wantsSpaFallback(req('GET', '/api/v1/x', 'text/html'))).toBe(false);
    expect(wantsSpaFallback(req('GET', '/api', 'text/html'))).toBe(false);
    expect(wantsSpaFallback(req('GET', '/api/%2e', 'text/html'))).toBe(false);
    expect(wantsSpaFallback(req('GET', '/%61pi/v1/x', 'text/html'))).toBe(false); // デコード後で判定
    expect(wantsSpaFallback(req('GET', '/apix', 'text/html'))).toBe(true);
  });
});
