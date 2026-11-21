import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/** スモークテストの判定（docker/bin/smoke-lib.mjs。純粋な関数。ADR-006 追記案 2.・4.、RV7-010）。 */
const lib: any = await import(
  pathToFileURL(
    join(resolve(import.meta.dirname, '..', '..', '..'), 'docker', 'bin', 'smoke-lib.mjs'),
  ).href
);

const HTML = (id: string, extra = '') =>
  `<!doctype html><html><head><meta charset="UTF-8" /><meta name="build-id" content="${id}" />${extra}` +
  '<script type="module" crossorigin src="/assets/index-abc123.js"></script></head><body><div id="root"></div></body></html>';

const GOOD_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-cache',
  'content-security-policy': "default-src 'none'",
  'x-content-type-options': 'nosniff',
};

describe('スモークテストの判定', () => {
  it('meta の build-id を読む（属性の順序・引用符の違いを許す）。無ければ null', () => {
    expect(lib.extractBuildIdMeta(HTML('b-1'))).toBe('b-1');
    expect(lib.extractBuildIdMeta("<meta content='x-2' name='build-id'>")).toBe('x-2');
    expect(lib.extractBuildIdMeta('<meta name="viewport" content="width=1">')).toBeNull();
    expect(lib.extractBuildIdMeta('<html></html>')).toBeNull();
  });

  it('script は /assets/ の下の同一オリジンのものだけ', () => {
    const html =
      '<script src="/assets/a.js"></script><script src="https://evil.example.invalid/x.js"></script><script>1</script>';
    expect(lib.extractScriptPaths(html)).toEqual(['/assets/a.js']);
  });

  it('index.html：meta と、JS に埋め込まれたビルド ID の両方が期待する値と一致すれば合格', () => {
    const problems = lib.checkIndex(
      { status: 200, headers: GOOD_HEADERS, body: HTML('b-1') },
      ['…var o="b-1";…'],
      'b-1',
    );
    expect(problems).toEqual([]);
  });

  it('JS の埋め込みが、テンプレートリテラル・単引用符でも合格（Vite の出力。RV6-028）。長い別の ID の一部は不合格', () => {
    for (const js of ['function a(){return`b-1`}', "var o='b-1'"]) {
      expect(
        lib.checkIndex({ status: 200, headers: GOOD_HEADERS, body: HTML('b-1') }, [js], 'b-1'),
        js,
      ).toEqual([]);
    }
    const p = lib.checkIndex(
      { status: 200, headers: GOOD_HEADERS, body: HTML('b-1') },
      ['var o="b-10"'],
      'b-1',
    );
    expect(p.join()).toContain('__BUILD_ID__');
  });

  it('meta だけ一致して JS の埋め込みが違えば不合格（取り違え）。逆も不合格', () => {
    const a = lib.checkIndex(
      { status: 200, headers: GOOD_HEADERS, body: HTML('b-1') },
      ['var o="b-0"'],
      'b-1',
    );
    expect(a.join()).toContain('__BUILD_ID__');
    const b = lib.checkIndex(
      { status: 200, headers: GOOD_HEADERS, body: HTML('b-0') },
      ['var o="b-1"'],
      'b-1',
    );
    expect(b.join()).toContain('meta');
  });

  it('meta がない・script がない・ヘッダーが足りない・200 でないときは、それぞれ不合格', () => {
    const missingMeta = lib.checkIndex(
      { status: 200, headers: GOOD_HEADERS, body: '<html></html>' },
      ['"b-1"'],
      'b-1',
    );
    expect(missingMeta.join()).toContain('build-id');
    const noScript = lib.checkIndex(
      { status: 200, headers: GOOD_HEADERS, body: HTML('b-1') },
      [],
      'b-1',
    );
    expect(noScript.join()).toContain('script');
    const headers = lib.checkIndex(
      { status: 200, headers: { 'content-type': 'text/html' }, body: HTML('b-1') },
      ['"b-1"'],
      'b-1',
    );
    expect(headers.join()).toContain('Cache-Control');
    expect(headers.join()).toContain('Content-Security-Policy');
    expect(headers.join()).toContain('nosniff');
    expect(
      lib.checkIndex({ status: 503, headers: GOOD_HEADERS, body: HTML('b-1') }, ['"b-1"'], 'b-1')
        .length,
    ).toBeGreaterThan(0);
  });

  it('/healthz は 200 と status:ok。認証なしの /api/v1/sync は 401', () => {
    expect(lib.checkHealth({ status: 200, body: '{"status":"ok"}' })).toEqual([]);
    expect(lib.checkHealth({ status: 503, body: '{"status":"unavailable"}' })).toHaveLength(1);
    expect(lib.checkHealth({ status: 200, body: 'ok' })).toHaveLength(1);
    expect(lib.checkSyncRequiresAuth({ status: 401 })).toEqual([]);
    expect(lib.checkSyncRequiresAuth({ status: 200 })).toHaveLength(1);
    expect(lib.checkSyncRequiresAuth({ status: 404 })).toHaveLength(1);
  });

  it('SMOKE_BASE_URL は https のホストだけ（パス・認証情報・http は不可）', () => {
    expect(lib.parseBaseUrl('https://koutei.example.invalid:8443')).toEqual({
      origin: 'https://koutei.example.invalid:8443',
    });
    for (const bad of [
      'http://koutei.example.invalid:8443',
      'https://u:p@koutei.example.invalid',
      'https://koutei.example.invalid/x',
      'https://koutei.example.invalid/?a=1',
      'not a url',
    ]) {
      expect(lib.parseBaseUrl(bad).error, bad).toBeDefined();
    }
  });
});
