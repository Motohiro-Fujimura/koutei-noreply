/**
 * SECT-009・SECT-010 の確認：DB を使わない単体の試験（接続先の確認と psql に渡す環境変数）。
 * fixture（DB を使う auto fixture）は使わず、@playwright/test を直接使う。
 */
import { expect, test } from '@playwright/test';
import { assertLocalHost, hostnameOf, psqlEnv } from '../support/env.js';

test.describe('[ENV-GUARD] 接続先の確認', () => {
  test('IPv6 の角かっこを外してホスト名を取る（SECT-010）', () => {
    expect(hostnameOf('postgresql://u:p@[::1]:5432/db')).toBe('::1');
    expect(hostnameOf('postgresql://u:p@localhost:5432/db')).toBe('localhost');
    expect(() => assertLocalHost('postgresql://u:p@[::1]:5432/db')).not.toThrow();
    expect(() => assertLocalHost('postgresql://u:p@127.0.0.1:5432/db')).not.toThrow();
  });

  test('ループバック以外は許可が無ければ止まる', () => {
    const saved = process.env['E2E_ALLOW_REMOTE_DB'];
    delete process.env['E2E_ALLOW_REMOTE_DB'];
    try {
      expect(() => assertLocalHost('postgresql://u:p@[2001:db8::1]:5432/db')).toThrow();
      expect(() => assertLocalHost('postgresql://u:p@db.example.com:5432/db')).toThrow();
    } finally {
      if (saved !== undefined) process.env['E2E_ALLOW_REMOTE_DB'] = saved;
    }
  });

  test('psql に接続先を変える PG* 変数を渡さない（SECT-009）', () => {
    const env = psqlEnv(
      {
        PGHOSTADDR: '10.0.0.9',
        PGHOST: 'other',
        pgport: '1',
        PGSERVICE: 's',
        PGSERVICEFILE: 'f',
        PGPASSWORD: 'old',
        PGREQUIREAUTH: 'none',
        PGSSLNEGOTIATION: 'direct',
        PGGSSENCMODE: 'disable',
        PGLOADBALANCEHOSTS: 'random',
        pgfuturevariable: 'x',
        PATH: '/bin',
      },
      'new',
    );
    for (const k of ['PGHOSTADDR', 'PGHOST', 'pgport', 'PGSERVICE', 'PGSERVICEFILE']) {
      expect(env[k]).toBeUndefined();
    }
    // PG で始まるものは PGPASSWORD だけ（許可の一覧の方式。SECG-002）
    expect(Object.keys(env).filter((k) => k.toUpperCase().startsWith('PG'))).toEqual([
      'PGPASSWORD',
    ]);
    expect(env['PGPASSWORD']).toBe('new');
    expect(env['PATH']).toBe('/bin');
  });
});
