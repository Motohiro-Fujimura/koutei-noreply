import { isAbsolute } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';
import { TEST_AUTH_ENV, TEST_KEYS } from './test-support/config.js';

const SECRET = 'S3cretPassw0rdThatMustNotLeak';
const valid = {
  DATABASE_URL: `postgresql://app_user:${SECRET}@localhost:5432/koutei_dev`,
  ...TEST_AUTH_ENV,
};

describe('loadConfig', () => {
  it('必須の DATABASE_URL と認証の鍵だけで、既定値が入る', () => {
    const c = loadConfig(valid);
    expect(c).toMatchObject({
      nodeEnv: 'development',
      host: '0.0.0.0',
      port: 3000,
      logLevel: 'info',
      dbPoolMax: 10,
      trustProxyHops: 1,
      auditLogIp: true,
      maintenanceMode: false,
      buildId: 'dev',
    });
    expect(c.databaseUrl).toBe(valid.DATABASE_URL);
  });

  it('文字列の環境変数を数値・真偽値に変換する', () => {
    const c = loadConfig({
      ...valid,
      PORT: '8080',
      DB_POOL_MAX: '25',
      TRUST_PROXY_HOPS: '2',
      AUDIT_LOG_IP: 'off',
      MAINTENANCE_MODE: 'true',
      NODE_ENV: 'production',
      PWNED_PASSWORDS_ENABLED: 'true',
      BUILD_ID: 'b20261118',
      LOG_LEVEL: 'warn',
    });
    expect(c.port).toBe(8080);
    expect(c.dbPoolMax).toBe(25);
    expect(c.trustProxyHops).toBe(2);
    expect(c.auditLogIp).toBe(false);
    expect(c.maintenanceMode).toBe(true);
    expect(c.nodeEnv).toBe('production');
    expect(c.logLevel).toBe('warn');
  });

  it('DATABASE_URL がなければ起動しない', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
  });

  describe('認証の鍵（データ編 2.2.1・2.2.3、Secrets Manager から注入）', () => {
    it('鍵・暗号鍵の一覧・既定値を読み込む', () => {
      const c = loadConfig(valid);
      expect(c.auth.loginKeyHmacKey).toHaveLength(32);
      expect(c.auth.enrollCodeHmacKey).toHaveLength(32);
      expect(c.auth.loginKeyHmacKey.equals(c.auth.enrollCodeHmacKey)).toBe(false);
      expect([...c.auth.totpKeys.keys()]).toEqual([1, 2]);
      expect(c.auth.totpKeyId).toBe(1);
      expect(c.auth.allowedOrigins).toEqual([]);
      expect(c.auth.pwnedPasswordsEnabled).toBe(false);
    });

    it.each(['LOGIN_KEY_HMAC_KEY', 'ENROLL_CODE_HMAC_KEY', 'TOTP_ENCRYPTION_KEYS'])(
      '%s がなければ起動しない',
      (key) => {
        const env: Record<string, string | undefined> = { ...valid };
        delete env[key];
        expect(() => loadConfig(env)).toThrow(ConfigError);
      },
    );

    it('HMAC の鍵が 32 バイト未満なら拒否し、値をメッセージに出さない', () => {
      const short = Buffer.alloc(16, 0x55).toString('base64');
      let message = '';
      try {
        loadConfig({ ...valid, LOGIN_KEY_HMAC_KEY: short });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toContain('LOGIN_KEY_HMAC_KEY');
      expect(message).not.toContain(short);
    });

    it.each([
      ['鍵 ID が数字でない', `x:${TEST_KEYS.totpKey1}`],
      ['鍵 ID が 0', `0:${TEST_KEYS.totpKey1}`],
      ['鍵 ID が 256', `256:${TEST_KEYS.totpKey1}`],
      ['鍵が 32 バイトでない', `1:${Buffer.alloc(31).toString('base64')}`],
      ['区切りがない', TEST_KEYS.totpKey1],
    ])('TOTP の暗号鍵の指定が不正（%s）なら拒否', (_n, value) => {
      expect(() => loadConfig({ ...valid, TOTP_ENCRYPTION_KEYS: value })).toThrow(ConfigError);
    });

    it('使う鍵 ID が一覧になければ起動しない', () => {
      expect(() => loadConfig({ ...valid, TOTP_ENCRYPTION_KEY_ID: '3' })).toThrow(ConfigError);
      expect(loadConfig({ ...valid, TOTP_ENCRYPTION_KEY_ID: '2' }).auth.totpKeyId).toBe(2);
    });

    it('ALLOWED_ORIGINS はカンマ区切りで読み、空要素を捨てる', () => {
      const c = loadConfig({ ...valid, ALLOWED_ORIGINS: 'http://localhost:5173, ,http://a.test' });
      expect(c.auth.allowedOrigins).toEqual(['http://localhost:5173', 'http://a.test']);
    });
  });

  it('接続文字列の形式が違えば起動しない', () => {
    expect(() => loadConfig({ ...valid, DATABASE_URL: 'mysql://x' })).toThrow(ConfigError);
  });

  it.each([
    ['PORT', '0'],
    ['PORT', '65536'],
    ['PORT', 'abc'],
    ['DB_POOL_MAX', '0'],
    ['DB_POOL_MAX', '101'],
    ['TRUST_PROXY_HOPS', '-1'],
    ['LOG_LEVEL', 'verbose'],
    ['NODE_ENV', 'staging'],
    ['MAINTENANCE_MODE', 'yes'],
  ])('境界・不正な値（%s=%s）は拒否', (key, value) => {
    expect(() => loadConfig({ ...valid, [key]: value })).toThrow(ConfigError);
  });

  it('PORT の境界：1 と 65535 は通る', () => {
    expect(loadConfig({ ...valid, PORT: '1' }).port).toBe(1);
    expect(loadConfig({ ...valid, PORT: '65535' }).port).toBe(65535);
  });

  it('エラーメッセージに秘密の値（接続文字列のパスワード）を含めない', () => {
    let message = '';
    try {
      loadConfig({ ...valid, DATABASE_URL: `mysql://u:${SECRET}@h/db` });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toContain(SECRET);
    expect(message).toContain('DATABASE_URL');
  });
});

describe('loadConfig：鍵と本番の検査（SEC-058・SEC-055・RV1-016）', () => {
  const problemsOf = (env: Record<string, string>): string => {
    try {
      loadConfig(env);
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      return (e as ConfigError).message;
    }
    return '';
  };
  const prod = {
    ...valid,
    NODE_ENV: 'production',
    PWNED_PASSWORDS_ENABLED: 'true',
    BUILD_ID: 'b20261118',
  };

  it('2つの HMAC の鍵が同じ値なら起動しない（値は出さない）', () => {
    const msg = problemsOf({ ...valid, ENROLL_CODE_HMAC_KEY: TEST_KEYS.loginKey });
    expect(msg).toContain('ENROLL_CODE_HMAC_KEY');
    expect(msg).not.toContain(TEST_KEYS.loginKey);
  });

  it('TOTP の鍵 ID が重複していたら起動しない', () => {
    const msg = problemsOf({
      ...valid,
      TOTP_ENCRYPTION_KEYS: `1:${TEST_KEYS.totpKey1},1:${TEST_KEYS.totpKey2}`,
    });
    expect(msg).toContain('TOTP_ENCRYPTION_KEYS');
  });

  it('base64 を厳密に検査する：base64 でない文字・パディングなし・形の崩れた値は通らない', () => {
    const good = TEST_KEYS.loginKey; // 44 文字（パディングあり）
    for (const bad of [
      `${good.slice(0, 10)}!!${good.slice(12)}`, // 途中に base64 でない文字（読み飛ばされて 32 バイトになる）
      good.replace(/=+$/, ''), // パディングなし
      `${good}
`,
      `${good.slice(0, 20)}-_${good.slice(22)}`, // URL 安全の文字集合
      'A'.repeat(43) + 'B=', // 正規の表記でない（末尾のビットが 0 でない）
    ]) {
      expect(problemsOf({ ...valid, LOGIN_KEY_HMAC_KEY: bad }), bad).toContain(
        'LOGIN_KEY_HMAC_KEY',
      );
    }
    expect(
      problemsOf({ ...valid, TOTP_ENCRYPTION_KEYS: `1:${good.slice(0, 20)}@${good.slice(21)}` }),
    ).toContain('TOTP_ENCRYPTION_KEYS');
    expect(() => loadConfig({ ...valid })).not.toThrow();
  });

  it('production：ALLOWED_ORIGINS は空でなければ起動しない（開発では受け付ける）', () => {
    expect(problemsOf({ ...prod, ALLOWED_ORIGINS: 'http://localhost:5173' })).toContain(
      'ALLOWED_ORIGINS',
    );
    expect(() => loadConfig({ ...valid, ALLOWED_ORIGINS: 'http://localhost:5173' })).not.toThrow();
    expect(() => loadConfig(prod)).not.toThrow();
  });

  it('production：PWNED_PASSWORDS_ENABLED の明示が必要。URL は https: だけ', () => {
    const { PWNED_PASSWORDS_ENABLED: _omit, ...withoutPwned } = prod;
    expect(problemsOf(withoutPwned)).toContain('PWNED_PASSWORDS_ENABLED');
    expect(() => loadConfig({ ...prod, PWNED_PASSWORDS_ENABLED: 'false' })).not.toThrow();
    expect(problemsOf({ ...prod, PWNED_PASSWORDS_URL: 'http://pwned.example/range/' })).toContain(
      'PWNED_PASSWORDS_URL',
    );
    expect(() =>
      loadConfig({ ...prod, PWNED_PASSWORDS_URL: 'https://pwned.example/range/' }),
    ).not.toThrow();
    // 開発では http も受け付ける
    expect(() =>
      loadConfig({ ...valid, PWNED_PASSWORDS_URL: 'http://localhost:9999/range/' }),
    ).not.toThrow();
  });
  it('production：BUILD_ID の明示が必要（未設定・dev のままでは起動しない。開発では既定の dev を使える）', () => {
    const { BUILD_ID: _omit, ...withoutBuildId } = prod;
    expect(problemsOf(withoutBuildId)).toContain('BUILD_ID');
    expect(problemsOf({ ...prod, BUILD_ID: 'dev' })).toContain('BUILD_ID');
    expect(problemsOf({ ...prod, BUILD_ID: '   ' })).toContain('BUILD_ID');
    expect(loadConfig({ ...prod, BUILD_ID: 'a'.repeat(64) }).buildId).toBe('a'.repeat(64)); // 境界（64文字）
    expect(problemsOf({ ...prod, BUILD_ID: 'a'.repeat(65) })).toContain('BUILD_ID');
    expect(loadConfig(valid).buildId).toBe('dev');
  });

  describe('WEB_DIST_DIR（画面の配信。RV6-004）', () => {
    it('未設定なら配信しない。指定したら絶対パスにする', () => {
      expect(loadConfig(valid).webDistDir).toBeUndefined();
      const c = loadConfig({ ...valid, WEB_DIST_DIR: 'apps/web/dist' });
      expect(c.webDistDir).toBeDefined();
      expect(isAbsolute(c.webDistDir as string)).toBe(true);
      expect(() => loadConfig({ ...valid, WEB_DIST_DIR: '' })).toThrow('WEB_DIST_DIR');
    });
  });
});
