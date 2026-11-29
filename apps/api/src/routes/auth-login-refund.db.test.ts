/**
 * RVF-089・SEC-207：ログインで、試行の確保だけが成功し、利用者の検索が DB の一時的な失敗で例外になったとき、
 * 確保した試行を返すこと（誤りではない失敗は数えない。SEC-065 の「誤りの失敗は返さない」とは逆の側）。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../db/client.js';
import {
  call,
  createTestApp,
  createUser,
  loginKeyOf,
  type TestApp,
} from '../test-support/db-app.js';

const hooks = vi.hoisted(() => ({
  /** true の間、user.findUnique だけが例外を投げる（検索の一時的な失敗）。 */
  failUserLookup: false,
}));
vi.mock('../db/client.js', async (importOriginal) => {
  const orig = await importOriginal<typeof Client>();
  return {
    ...orig,
    createPrismaClient: (...args: Parameters<typeof orig.createPrismaClient>) =>
      orig.createPrismaClient(...args).$extends({
        query: {
          user: {
            findUnique: async ({
              args: a,
              query,
            }: {
              args: unknown;
              query: (x: unknown) => Promise<unknown>;
            }) => {
              if (hooks.failUserLookup) throw new Error('simulated lookup failure');
              return query(a);
            },
          },
        },
      }) as unknown as ReturnType<typeof orig.createPrismaClient>,
  };
});

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  hooks.failUserLookup = false;
});

const LOGIN = '/api/v1/auth/login';

describe('RVF-089・SEC-207：検索の失敗では、確保した試行を返す', () => {
  it('検索だけが失敗（500）しても、login_throttles の行は残らない', async () => {
    const u = await createUser(t);
    const key = loginKeyOf(t.config.auth.loginKeyHmacKey, u.loginId);
    hooks.failUserLookup = true;
    const r = await call(t, {
      method: 'POST',
      url: LOGIN,
      body: { loginId: u.loginId, password: u.password },
    });
    hooks.failUserLookup = false;
    expect(r.status).toBe(500);
    expect(await t.owner.loginThrottle.findUnique({ where: { loginKey: key } })).toBeNull();
  });

  it('検索の失敗を5回続けても、ロックされず、正しい資格でログインできる', async () => {
    const u = await createUser(t);
    hooks.failUserLookup = true;
    for (let i = 0; i < 5; i++) {
      const r = await call(t, {
        method: 'POST',
        url: LOGIN,
        body: { loginId: u.loginId, password: u.password },
      });
      expect(r.status).toBe(500);
    }
    hooks.failUserLookup = false;
    const ok = await call(t, {
      method: 'POST',
      url: LOGIN,
      body: { loginId: u.loginId, password: u.password },
    });
    expect(ok.status).toBe(200);
  });
});
