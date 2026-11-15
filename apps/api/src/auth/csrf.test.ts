import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { AppError } from '../http/app-error.js';
import { assertCsrfToken, assertSameOrigin, isMutating, isSameOrigin } from './csrf.js';

function req(
  headers: Record<string, string>,
  method = 'POST',
  protocol: 'http' | 'https' = 'https',
): FastifyRequest {
  return { headers, method, protocol } as unknown as FastifyRequest;
}

const HOST = { host: 'app.example.jp' };

describe('同一オリジンの判定（API 2.1、SEC-014）', () => {
  it('Origin が要求先（スキーム・ホスト）と一致すれば通る', () => {
    expect(isSameOrigin(req({ ...HOST, origin: 'https://app.example.jp' }), [])).toBe(true);
  });

  it('ポート付きのホストも比べる（開発：localhost:5173）', () => {
    expect(
      isSameOrigin(
        req({ host: 'localhost:5173', origin: 'http://localhost:5173' }, 'POST', 'http'),
        [],
      ),
    ).toBe(true);
    expect(
      isSameOrigin(
        req({ host: 'localhost:5173', origin: 'http://localhost:3000' }, 'POST', 'http'),
        [],
      ),
    ).toBe(false);
  });

  it.each([
    ['別のホスト', 'https://evil.example'],
    ['スキームが違う（http）', 'http://app.example.jp'],
    ['サブドメイン', 'https://x.app.example.jp'],
    ['null（サンドボックスの iframe など）', 'null'],
    ['URL でない', 'not a url'],
    ['空', ''],
  ])('Origin が %s なら拒否', (_n, origin) => {
    expect(isSameOrigin(req({ ...HOST, origin }), [])).toBe(false);
  });

  it('Origin がなければ Sec-Fetch-Site: same-origin だけ通る（same-site・cross-site・none は拒否）', () => {
    expect(isSameOrigin(req({ ...HOST, 'sec-fetch-site': 'same-origin' }), [])).toBe(true);
    for (const v of ['same-site', 'cross-site', 'none']) {
      expect(isSameOrigin(req({ ...HOST, 'sec-fetch-site': v }), []), v).toBe(false);
    }
  });

  it('Origin と Sec-Fetch-Site の両方がなければ拒否する（SEC-014）', () => {
    expect(isSameOrigin(req({ ...HOST }), [])).toBe(false);
  });

  it('Origin が一致していても Sec-Fetch-Site が same-origin でなければ拒否（多層の防御）', () => {
    expect(
      isSameOrigin(
        req({ ...HOST, origin: 'https://app.example.jp', 'sec-fetch-site': 'cross-site' }),
        [],
      ),
    ).toBe(false);
  });

  it('設定の許可リスト（開発の例外）に完全一致する Origin は通る', () => {
    const r = req({ host: 'api.internal:3000', origin: 'http://localhost:5173' }, 'POST', 'http');
    expect(isSameOrigin(r, [])).toBe(false);
    expect(isSameOrigin(r, ['http://localhost:5173'])).toBe(true);
    expect(isSameOrigin(r, ['http://localhost:5174'])).toBe(false);
  });
});

describe('変更系の検査', () => {
  it('POST・PUT・PATCH・DELETE が対象。GET・HEAD は対象外（ヘッダーがなくても通る）', () => {
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) expect(isMutating(m), m).toBe(true);
    for (const m of ['GET', 'HEAD', 'OPTIONS']) expect(isMutating(m), m).toBe(false);
    expect(() => assertSameOrigin(req({}, 'GET'), [])).not.toThrow();
    expect(() => assertCsrfToken(req({}, 'GET'), 'tok')).not.toThrow();
  });

  it('同一オリジンでない変更は 403 CSRF_TOKEN_INVALID', () => {
    expect(() => assertSameOrigin(req({ ...HOST }, 'DELETE'), [])).toThrow(AppError);
    try {
      assertSameOrigin(req({ ...HOST, origin: 'https://evil.example' }, 'PATCH'), []);
    } catch (e) {
      expect((e as AppError).code).toBe('CSRF_TOKEN_INVALID');
    }
  });

  it('CSRF トークン：一致すれば通り、欠落・不一致・長さ違い・空は 403 CSRF_TOKEN_INVALID', () => {
    const tok = 'a'.repeat(43);
    expect(() => assertCsrfToken(req({ 'x-csrf-token': tok }), tok)).not.toThrow();
    const cases: Record<string, string>[] = [
      {},
      { 'x-csrf-token': '' },
      { 'x-csrf-token': 'b'.repeat(43) },
      { 'x-csrf-token': tok.slice(1) },
      { 'x-csrf-token': `${tok}x` },
    ];
    for (const h of cases) {
      expect(() => assertCsrfToken(req(h), tok), JSON.stringify(h)).toThrowError(
        expect.objectContaining({ code: 'CSRF_TOKEN_INVALID' }) as Error,
      );
    }
  });
});
