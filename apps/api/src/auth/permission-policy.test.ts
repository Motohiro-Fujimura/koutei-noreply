import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import {
  LEGACY_ROUTE_POLICIES,
  SESSION_WITHOUT_ROLES_ALLOWED,
  enforceRoutePolicies,
  policyFor,
  routePolicyProblem,
} from './permission-policy.js';

describe('policyFor', () => {
  it('管理者専用は roles が admin だけの session、公開は public', () => {
    expect(policyFor(20)).toEqual({ mode: 'session', roles: ['admin'] });
    expect(policyFor(8)).toEqual({ mode: 'public' });
    expect(policyFor(44, { activity: 'always' })).toMatchObject({ activity: 'always' });
  });
});

describe('routePolicyProblem（SEC-072）', () => {
  it('権限表から作った宣言と、許可一覧のルートは通る', () => {
    expect(routePolicyProblem('POST', '/api/v1/projects', policyFor(20))).toBeNull();
    expect(
      routePolicyProblem('GET', '/api/v1/auth/session', { mode: 'session', states: ['ok'] }),
    ).toBeNull();
    expect(
      routePolicyProblem('POST', '/api/v1/users', { mode: 'session', roles: ['admin'] }),
    ).toBeNull();
  });

  it('宣言がない・ロールのない session・表にも許可一覧にもない宣言は拒否する', () => {
    expect(routePolicyProblem('GET', '/api/v1/x', undefined)).toContain('宣言がありません');
    // 新しいルートが mode: 'session' だけを手で書く（全ロールに開く）
    expect(routePolicyProblem('POST', '/api/v1/projects', { mode: 'session' })).toContain('roles');
    // roles を書いていても、表を通さない新しいルートは拒否する
    expect(
      routePolicyProblem('POST', '/api/v1/new', { mode: 'session', roles: ['admin'] }),
    ).toContain('権限表');
    expect(routePolicyProblem('GET', '/api/v1/new', { mode: 'public' })).toContain('権限表');
  });

  it('ロールなしの session が許されるのは、許可一覧の3つだけ', () => {
    expect([...SESSION_WITHOUT_ROLES_ALLOWED].sort()).toEqual([
      'GET /api/v1/auth/session',
      'GET /api/v1/users/directory',
      'POST /api/v1/auth/password',
    ]);
    for (const key of SESSION_WITHOUT_ROLES_ALLOWED)
      expect(LEGACY_ROUTE_POLICIES.has(key)).toBe(true);
  });
});

describe('enforceRoutePolicies', () => {
  it('不正な宣言の /api/v1 のルートを登録すると、起動時に例外を投げる。/api 以外は対象外', async () => {
    const app = Fastify();
    enforceRoutePolicies(app);
    app.get('/healthz', () => ({ ok: true }));
    expect(() =>
      app.get('/api/v1/oops', { config: { policy: { mode: 'session' } } }, () => 1),
    ).toThrow(/権限の宣言が不正/);
    expect(() => app.get('/api/v1/none', () => 1)).toThrow(/宣言がありません/);
    app.get('/api/v1/projects', { config: { policy: policyFor(19) } }, () => 1);
    await app.close();
  });
});
