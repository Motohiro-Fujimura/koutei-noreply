import { describe, expect, it } from 'vitest';
import { decodedPathOf, routePathOf } from './route-path.js';

describe('routePathOf / decodedPathOf（SEC-052）', () => {
  it('ルートが当たっていれば、登録したパターンを使う（URL のエンコードに左右されない）', () => {
    expect(
      routePathOf({
        url: '/api/v1/auth/%6Cogin',
        routeOptions: { url: '/api/v1/auth/login' } as never,
      }),
    ).toBe('/api/v1/auth/login');
  });

  it('ルートがなければ、クエリを除いてデコードしたパス', () => {
    expect(routePathOf({ url: '/%61pi/v1/x?a=1', routeOptions: {} as never })).toBe('/api/v1/x');
    expect(decodedPathOf('/api/%76%31')).toBe('/api/v1');
  });

  it('デコードできないパスは、安全側に API のパスとして扱う', () => {
    expect(decodedPathOf('/x/%ZZ').startsWith('/api/')).toBe(true);
  });
});
