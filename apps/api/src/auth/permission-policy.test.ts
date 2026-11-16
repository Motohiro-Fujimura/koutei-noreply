import Fastify from 'fastify';
import { PERMISSIONS } from '@app/shared';
import { describe, expect, it } from 'vitest';
import {
  LEGACY_ROUTE_POLICIES,
  enforceRoutePolicies,
  policyFor,
  routePolicyProblem,
} from './permission-policy.js';

describe('policyFor', () => {
  it('管理者専用は roles が admin だけの session、公開は public', () => {
    expect(policyFor(20)).toEqual({ mode: 'session', roles: ['admin'] });
    expect(policyFor(8)).toEqual({ mode: 'public' });
    expect(policyFor(1)).toEqual({ mode: 'public' });
  });

  it('状態・再認証・最後の操作の扱いは、権限表から作る（インクリメント1のルートの移行。RV2-005(c)）', () => {
    expect(policyFor(2)).toEqual({
      mode: 'optional',
      roles: ['admin', 'member', 'viewer'],
      states: [
        'ok',
        'mfa_verification_required',
        'password_change_required',
        'mfa_enrollment_required',
      ],
      activity: 'none',
    });
    expect(policyFor(3)).toMatchObject({ mode: 'session', activity: 'always' });
    expect(policyFor(4)).toMatchObject({ states: ['password_change_required', 'ok'] });
    expect(policyFor(5)).toEqual({
      mode: 'session',
      roles: ['admin'],
      states: ['mfa_verification_required'],
    });
    expect(policyFor(6)).toMatchObject({
      roles: ['admin'],
      states: ['mfa_enrollment_required', 'ok'],
    });
    // 再認証：#15〜#17 だけガードが要求する。条件つき（#10・#12〜#14）はハンドラが判定するので付けない。
    for (const id of [15, 16, 17] as const) expect(policyFor(id).reauth).toBe(true);
    for (const id of [10, 12, 13, 14] as const) expect(policyFor(id).reauth).toBeUndefined();
    expect(policyFor(64)).toEqual({ mode: 'session', roles: ['admin'] });
  });

  it('表のすべての行から宣言を作れる。ロールは表の○・○(M) と一致する', () => {
    for (const e of PERMISSIONS) {
      const p = policyFor(e.id);
      if ('public' in e) {
        expect(p).toEqual({ mode: 'public' });
        continue;
      }
      const expected = (['admin', 'member', 'viewer'] as const).filter((r) => e[r] !== 'deny');
      expect(p.roles, `#${e.id}`).toEqual(expected);
    }
  });

  it('SEC-086：上書きの引数はない。返す値と配列は固められていて、書き換えられない', () => {
    expect(policyFor.length).toBe(1);
    const p = policyFor(20);
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.roles)).toBe(true);
    expect(() => (p.roles as string[]).push('viewer')).toThrow(TypeError);
    expect(() => {
      (p as { reauth?: boolean }).reauth = false;
    }).toThrow(TypeError);
    // 表の配列そのものは固めない（コピーを固める）。ほかの呼び出しに影響しない。
    expect(policyFor(20).roles).toEqual(['admin']);
    const withStates = policyFor(4);
    expect(Object.isFrozen(withStates.states)).toBe(true);
    for (const e of [1, 8, 20, 44].map((id) => policyFor(id as 1)))
      expect(Object.isFrozen(e)).toBe(true);
  });
});

describe('routePolicyProblem（SEC-072）', () => {
  it('権限表から作った宣言は通る', () => {
    expect(routePolicyProblem('POST', '/api/v1/projects', policyFor(20))).toBeNull();
    expect(routePolicyProblem('GET', '/api/v1/auth/session', policyFor(3))).toBeNull();
    expect(routePolicyProblem('GET', '/api/v1/users/directory', policyFor(18))).toBeNull();
  });

  it('宣言がない・ロールのない session・表を通さない宣言は拒否する（許可一覧は空）', () => {
    expect(routePolicyProblem('GET', '/api/v1/x', undefined)).toContain('宣言がありません');
    // 新しいルートが mode: 'session' だけを手で書く（全ロールに開く）
    expect(routePolicyProblem('POST', '/api/v1/projects', { mode: 'session' })).toContain('roles');
    // 以前は許可一覧にあった形でも、手で書いた宣言は拒否する
    expect(routePolicyProblem('GET', '/api/v1/auth/session', { mode: 'session' })).toContain(
      'roles',
    );
    expect(
      routePolicyProblem('POST', '/api/v1/users', { mode: 'session', roles: ['admin'] }),
    ).toContain('権限表');
    expect(routePolicyProblem('GET', '/api/v1/new', { mode: 'public' })).toContain('権限表');
  });

  it('許可一覧（LEGACY_ROUTE_POLICIES）は空：全ルートを権限表に移した（B-58）', () => {
    expect(LEGACY_ROUTE_POLICIES.size).toBe(0);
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
