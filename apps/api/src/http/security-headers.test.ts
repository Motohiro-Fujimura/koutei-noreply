import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_SECURITY_POLICY } from '@app/shared';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { testConfig } from '../test-support/config.js';
import {
  CSP_VALUE,
  HSTS_VALUE,
  securityHeaders,
  warnIfCspReportOnlyInProduction,
} from './security-headers.js';

const apps: FastifyInstance[] = [];
function makeApp(env: Record<string, string> = {}): FastifyInstance {
  const config = testConfig(env);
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

describe('CSP の値（SEC-092 ②・SEC-017・SEC-018・SEC-122）', () => {
  it('API の値は shared の CONTENT_SECURITY_POLICY と同じ（画面の確認スクリプトも同じ定数を読む）', () => {
    expect(CSP_VALUE).toBe(CONTENT_SECURITY_POLICY);
  });

  it("既定は 'none'（default-src・base-uri）。画面に要る manifest-src も明示する", () => {
    expect(directives.get('default-src')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'none'"]);
    expect(directives.get('manifest-src')).toEqual(["'self'"]);
  });

  const directives = new Map(
    CSP_VALUE.split('; ').map((d) => {
      const [name, ...values] = d.split(' ');
      return [name, values] as const;
    }),
  );

  it('style-src・font-src・connect-src・script-src は自分のオリジンだけ（外部の資源・インラインを許さない）', () => {
    for (const name of ['script-src', 'style-src', 'font-src', 'connect-src']) {
      expect(directives.get(name), name).toEqual(["'self'"]);
    }
  });

  it('QR のために img-src だけ data: を許す。埋め込み・プラグイン・base・フォームの送信先を断つ', () => {
    expect(directives.get('img-src')).toEqual(["'self'", 'data:']);
    expect(directives.get('frame-ancestors')).toEqual(["'none'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('form-action')).toEqual(["'self'"]);
  });

  it("'unsafe-inline'・'unsafe-eval'・外部のオリジン・ワイルドカードを含まない", () => {
    expect(CSP_VALUE).not.toMatch(/unsafe-|https?:|\*/);
  });
});

describe('warnIfCspReportOnlyInProduction（RV7-012）', () => {
  const log = () => ({ info: vi.fn(), warn: vi.fn() });
  it('本番で報告だけなら warn と securityEvent（csp_report_only）を出す', () => {
    const l = log();
    expect(warnIfCspReportOnlyInProduction({ nodeEnv: 'production', cspReportOnly: true }, l)).toBe(
      true,
    );
    expect(l.warn).toHaveBeenCalledWith(
      expect.objectContaining({ securityEvent: 'csp_report_only' }),
      expect.any(String),
    );
  });
  it('本番でも拒否する設定なら、本番以外なら、何も出さない', () => {
    const l = log();
    expect(
      warnIfCspReportOnlyInProduction({ nodeEnv: 'production', cspReportOnly: false }, l),
    ).toBe(false);
    expect(
      warnIfCspReportOnlyInProduction({ nodeEnv: 'development', cspReportOnly: true }, l),
    ).toBe(false);
    expect(l.warn).not.toHaveBeenCalled();
  });
});

describe('securityHeaders', () => {
  it('HSTS は本番だけ。CSP_REPORT_ONLY で、拒否しない報告だけのヘッダーに切り替わる', () => {
    expect(securityHeaders({ production: false, cspReportOnly: false })).not.toHaveProperty(
      'strict-transport-security',
    );
    const prod = securityHeaders({ production: true, cspReportOnly: false });
    expect(prod['strict-transport-security']).toBe(HSTS_VALUE);
    expect(prod['content-security-policy']).toBe(CSP_VALUE);
    const ro = securityHeaders({ production: false, cspReportOnly: true });
    expect(ro['content-security-policy-report-only']).toBe(CSP_VALUE);
    expect(ro).not.toHaveProperty('content-security-policy');
  });
});

describe('応答のヘッダー', () => {
  it('成功・404・保守中の 503 のどれにも CSP などを付ける', async () => {
    const maintenance = makeApp({ MAINTENANCE_MODE: 'true' });
    const normal = makeApp();
    const targets = [
      await normal.inject({ method: 'GET', url: '/healthz' }),
      await normal.inject({ method: 'GET', url: '/api/v1/unknown' }),
      await maintenance.inject({ method: 'GET', url: '/api/v1/projects' }),
    ];
    expect(targets[2]?.statusCode).toBe(503);
    for (const res of targets) {
      expect(res.headers['content-security-policy']).toBe(CSP_VALUE);
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['strict-transport-security']).toBeUndefined(); // 試験は NODE_ENV=test
    }
  });

  it('本番では HSTS を付ける', async () => {
    const app = makeApp({
      NODE_ENV: 'production',
      PWNED_PASSWORDS_ENABLED: 'true',
      BUILD_ID: 'b1',
    });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.headers['strict-transport-security']).toBe(HSTS_VALUE);
  });
});
