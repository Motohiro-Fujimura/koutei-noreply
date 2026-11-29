import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertSafeTarget, normalizeFqdn, perfFetch } from './support.js';

// SEC-189・SEC-197・SEC-198。外へは接続しない（URL の組み立てだけ。通信は 127.0.0.1 のみ）。
const STG = 'app.stg.corp-site.jp';
const url = (h: string): URL => new URL(`https://${h}/`);
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = { d: process.env['PERF_DENY_HOSTS'], s: process.env['STG_FQDN'] };
  process.env['PERF_DENY_HOSTS'] = 'www.corp-site.jp';
  process.env['STG_FQDN'] = STG;
});
afterEach(() => {
  for (const [k, v] of [
    ['PERF_DENY_HOSTS', saved['d']],
    ['STG_FQDN', saved['s']],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('assertSafeTarget（SEC-189・SEC-197）', () => {
  it('設定済みで STG_FQDN と一致すれば通る', () => {
    expect(() => assertSafeTarget(url(STG), STG)).not.toThrow();
  });
  it('大文字・末尾のドット・前後の空白は正規化して比べる', () => {
    process.env['STG_FQDN'] = ` ${STG.toUpperCase()}. `;
    process.env['PERF_DENY_HOSTS'] = ' WWW.Corp-Site.JP. , ';
    expect(() => assertSafeTarget(url(`${STG}.`), `${STG}.`)).not.toThrow();
    expect(() => assertSafeTarget(url(STG), STG)).not.toThrow();
  });
  it('ループバックは未設定でも通る（開発環境）', () => {
    delete process.env['PERF_DENY_HOSTS'];
    delete process.env['STG_FQDN'];
    for (const h of ['127.0.0.1:3200', 'localhost:3200', '[::1]:3200']) {
      expect(() => assertSafeTarget(new URL(`http://${h}/`), undefined)).not.toThrow();
    }
  });
  it.each(['127.0.0.2', '0.0.0.0', '10.0.0.1:3200', 'localhost.', '[::2]:3200'])(
    'ループバックに似た宛先は、環境変数が未設定なら拒否（%s。通るのは 127.0.0.1・localhost・[::1] だけ）',
    (h) => {
      delete process.env['PERF_DENY_HOSTS'];
      delete process.env['STG_FQDN'];
      expect(() => assertSafeTarget(new URL(`http://${h}/`), undefined)).toThrow(/PERF_DENY_HOSTS/);
      expect(() => assertSafeTarget(new URL(`http://${h}/`), h.split(':')[0])).toThrow(
        /PERF_DENY_HOSTS/,
      );
    },
  );
  it('PERF_DENY_HOSTS が未設定なら拒否', () => {
    delete process.env['PERF_DENY_HOSTS'];
    expect(() => assertSafeTarget(url(STG), STG)).toThrow(/PERF_DENY_HOSTS/);
  });
  it.each([',', ' , ,', ' ', ''])('PERF_DENY_HOSTS が有効な要素 0 件（%j）なら拒否', (v) => {
    process.env['PERF_DENY_HOSTS'] = v;
    expect(() => assertSafeTarget(url(STG), STG)).toThrow(/PERF_DENY_HOSTS/);
  });
  it.each([
    '<本番のFQDN>,<本番の別名>',
    'x',
    'https://prod.example/,*',
    'app.example.com,x',
    'a.example.com',
    'b.invalid',
    'localhost',
    'x.y.<z>',
  ])('PERF_DENY_HOSTS に形の合わない・仮の値の要素があれば拒否（%j。SEC-203）', (v) => {
    process.env['PERF_DENY_HOSTS'] = v;
    expect(() => assertSafeTarget(url(STG), STG)).toThrow(/PERF_DENY_HOSTS/);
  });
  it('末尾の . は 1 つだけ除く（preflight.sh と同じ。SEC-205）', () => {
    expect(normalizeFqdn('a.b..')).toBe('a.b.');
    process.env['PERF_DENY_HOSTS'] = 'app.example.com..';
    expect(() => assertSafeTarget(url(STG), STG)).toThrow(/PERF_DENY_HOSTS/);
  });
  it('STG_FQDN が未設定・空なら拒否', () => {
    delete process.env['STG_FQDN'];
    expect(() => assertSafeTarget(url(STG), STG)).toThrow(/STG_FQDN が未設定/);
    process.env['STG_FQDN'] = '  ';
    expect(() => assertSafeTarget(url(STG), STG)).toThrow(/STG_FQDN が未設定/);
  });
  it('宛先が STG_FQDN と違えば拒否（stg の名前・--allow-remote が一致していても）', () => {
    const other = 'other.stg.corp-site.jp';
    expect(() => assertSafeTarget(url(other), other)).toThrow(/STG_FQDN と一致しない/);
  });
  it('宛先が拒否の一覧に入っていれば拒否（STG_FQDN と同じでも）', () => {
    process.env['PERF_DENY_HOSTS'] = `x.corp-site.jp, ${STG.toUpperCase()}.`;
    expect(() => assertSafeTarget(url(STG), STG)).toThrow(/本番を表す名前/);
  });
  it.each([
    'app stg.example.com',
    'https://app.stg.corp-site.jp',
    'app.stg.example.com:443',
    'stg',
    'a_b.stg.example.com',
    '-a.stg.example.com',
  ])('STG_FQDN が許可の文字・形に合わなければ拒否（%j）', (v) => {
    process.env['STG_FQDN'] = v;
    // 形の誤りの文（未設定の文ではない）で止まること
    expect(() => assertSafeTarget(url(STG), STG)).toThrow(/STG_FQDN はホスト名だけ/);
  });
  it.each(['app.stg.corp-site.jp\tx', 'app.stg.corp-site.jp\nx'])(
    'STG_FQDN の途中の空白・改行は除かず拒否（%j。RVF-072）',
    (v) => {
      process.env['STG_FQDN'] = v;
      expect(() => assertSafeTarget(url(STG), STG)).toThrow(/STG_FQDN はホスト名だけ/);
    },
  );
  it('前後のタブ・CR は除いて通す', () => {
    process.env['STG_FQDN'] = `\t${STG}\r`;
    expect(() => assertSafeTarget(url(STG), STG)).not.toThrow();
  });
  it('開発・E2E のポートは拒否', () => {
    expect(() => assertSafeTarget(new URL('http://127.0.0.1:3000/'), undefined)).toThrow(/ポート/);
  });
  it('--allow-remote が違えば拒否、stg を表さない名前も拒否', () => {
    expect(() => assertSafeTarget(url(STG), 'x.corp-site.jp')).toThrow(/--allow-remote/);
    process.env['STG_FQDN'] = 'app.example.org';
    expect(() => assertSafeTarget(url('app.example.org'), 'app.example.org')).toThrow(/stg/);
  });
  it('--allow-remote も正規化した値どうしで比べる（末尾のドット・大文字・前後の空白。RVF-077）', () => {
    expect(() => assertSafeTarget(url(STG), `${STG}.`)).not.toThrow();
    expect(() => assertSafeTarget(url(STG), ` ${STG.toUpperCase()} `)).not.toThrow();
    expect(() => assertSafeTarget(url(`${STG}.`), STG)).not.toThrow();
    expect(() => assertSafeTarget(url(STG), `${STG}..`)).toThrow(/--allow-remote/);
    expect(() => assertSafeTarget(url(STG), undefined)).toThrow(/--allow-remote/);
  });
  it('normalizeFqdn：前後の空白・タブ・CR だけ除く（途中は残す）', () => {
    expect(normalizeFqdn(' A.B. ')).toBe('a.b');
    expect(normalizeFqdn('\tA.B\r')).toBe('a.b');
    expect(normalizeFqdn('a b.c')).toBe('a b.c');
  });
});

describe('perfFetch（SEC-198）：3xx を追わない', () => {
  let server: Server;
  let base = '';
  const hits: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/redir') {
        res.writeHead(302, { location: '/landed' });
        res.end();
      } else {
        res.writeHead(200).end('ok');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('302 はそのまま 302 で返り、転送先へは行かない', async () => {
    hits.length = 0;
    const res = await perfFetch(`${base}/redir`);
    expect(res.status).toBe(302);
    expect(hits).toEqual(['/redir']);
  });
  it('3xx は成功の状態（200・201・204）に入らない', async () => {
    const res = await perfFetch(`${base}/redir`);
    expect([200, 201, 204]).not.toContain(res.status);
    expect((await perfFetch(`${base}/ok`)).status).toBe(200);
  });
});
