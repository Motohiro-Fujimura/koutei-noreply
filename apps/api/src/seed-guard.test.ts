import { describe, expect, it } from 'vitest';
import { checkSeedTarget } from '../prisma/seed/dev.js';

const url = (host: string, db: string) => `postgresql://app_owner:Pw0rdSecret@${host}:5432/${db}`;

describe('開発用 seed の接続先の許可リスト（SEC-049）', () => {
  it.each([
    ['localhost', 'koutei_dev'],
    ['127.0.0.1', 'koutei_test'],
    ['[::1]', 'x_dev'],
  ])('%s の %s は許可', (host, db) => {
    expect(checkSeedTarget(url(host, db), {})).toEqual({ allowed: true });
  });

  it.each([
    ['db.example.internal', 'koutei_dev'], // ホストが localhost でない
    ['localhost', 'koutei'], // 名前が _dev／_test で終わらない
    ['localhost', 'koutei_prod'],
    ['localhost', 'koutei_dev_shadow'],
    ['localhost', 'devx'],
    ['10.0.0.5', 'koutei_test'],
  ])('%s の %s は拒否（理由に接続文字列・パスワードを含めない）', (host, db) => {
    const r = checkSeedTarget(url(host, db), {});
    expect(r.allowed).toBe(false);
    if (!r.allowed) {
      expect(r.reason).not.toContain('Pw0rdSecret');
      expect(r.reason).toContain('ALLOW_DEV_SEED=1');
    }
  });

  it('ALLOW_DEV_SEED=1 のときだけ、許可リスト外も通る（それ以外の値は通らない）', () => {
    expect(
      checkSeedTarget(url('db.example.internal', 'koutei'), { ALLOW_DEV_SEED: '1' }).allowed,
    ).toBe(true);
    expect(
      checkSeedTarget(url('db.example.internal', 'koutei'), { ALLOW_DEV_SEED: 'true' }).allowed,
    ).toBe(false);
  });

  it.each([
    [
      '?host=',
      'postgresql://app_owner:Pw0rdSecret@localhost:5432/koutei_dev?host=db.example.internal',
    ],
    [
      '?hostaddr=',
      'postgresql://app_owner:Pw0rdSecret@localhost:5432/koutei_dev?hostaddr=10.0.0.5',
    ],
    [
      '?sslmode と一緒の host',
      'postgresql://app_owner:Pw0rdSecret@localhost/koutei_test?sslmode=disable&host=prod.example.internal',
    ],
  ])('接続文字列のクエリの %s は、ホスト名を上書きできるため拒否する（SEC-049 補足）', (_n, u) => {
    for (const env of [{}, { ALLOW_DEV_SEED: '1' }]) {
      const r = checkSeedTarget(u, env);
      expect(r.allowed).toBe(false);
      if (!r.allowed) expect(r.reason).not.toContain('Pw0rdSecret');
    }
  });

  it('host 以外のクエリ（sslmode など）は許可リストの判定に影響しない', () => {
    expect(
      checkSeedTarget(
        'postgresql://app_owner:Pw0rdSecret@localhost:5432/koutei_dev?sslmode=disable',
        {},
      ),
    ).toEqual({ allowed: true });
  });

  it('解釈できない接続文字列は拒否', () => {
    expect(checkSeedTarget('not a url', {}).allowed).toBe(false);
  });
});
