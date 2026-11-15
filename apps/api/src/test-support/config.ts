/**
 * 試験用の設定（実在の秘密ではない。試験のためだけの固定値）。
 * 本番・開発の鍵は環境変数（Secrets Manager）から読み、コードに書かない。
 */
import { loadConfig, type Config } from '../config.js';

/** 試験用の鍵（base64）。鍵ごとに違う値にして、取り違えを試験で検出できるようにする。 */
export const TEST_KEYS = {
  loginKey: Buffer.alloc(32, 0x11).toString('base64'),
  enrollKey: Buffer.alloc(32, 0x22).toString('base64'),
  totpKey1: Buffer.alloc(32, 0x33).toString('base64'),
  totpKey2: Buffer.alloc(32, 0x44).toString('base64'),
} as const;

export const TEST_AUTH_ENV = {
  LOGIN_KEY_HMAC_KEY: TEST_KEYS.loginKey,
  ENROLL_CODE_HMAC_KEY: TEST_KEYS.enrollKey,
  TOTP_ENCRYPTION_KEYS: `1:${TEST_KEYS.totpKey1},2:${TEST_KEYS.totpKey2}`,
  TOTP_ENCRYPTION_KEY_ID: '1',
  PWNED_PASSWORDS_ENABLED: 'false',
} as const;

/** DB を使わない試験用の設定。環境変数の上書きを渡せる。 */
export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '3000',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://u:p@localhost:5432/koutei_test',
    DB_POOL_MAX: '1',
    BUILD_ID: 'test',
    ...TEST_AUTH_ENV,
    ...overrides,
  });
}
