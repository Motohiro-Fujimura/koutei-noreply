// 開発用：apps/api/.env に、認証用の鍵が無ければ乱数で追加する（値は表示しない）。
//   node apps/api/scripts/add-dev-auth-keys.mjs
// 本番・stg の鍵は Secrets Manager から注入する（このスクリプトは使わない）。既にある項目は変更しない。
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const file = resolve(import.meta.dirname, '../.env');
const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
const has = (name) => new RegExp(`^${name}=\\S`, 'm').test(existing);
const key = () => randomBytes(32).toString('base64');

const lines = [];
if (!has('LOGIN_KEY_HMAC_KEY')) lines.push(`LOGIN_KEY_HMAC_KEY=${key()}`);
if (!has('ENROLL_CODE_HMAC_KEY')) lines.push(`ENROLL_CODE_HMAC_KEY=${key()}`);
if (!has('TOTP_ENCRYPTION_KEYS')) lines.push(`TOTP_ENCRYPTION_KEYS=1:${key()}`);
if (!has('TOTP_ENCRYPTION_KEY_ID')) lines.push('TOTP_ENCRYPTION_KEY_ID=1');
if (!has('PWNED_PASSWORDS_ENABLED')) lines.push('PWNED_PASSWORDS_ENABLED=false');

if (lines.length > 0) {
  const prefix = existing === '' || existing.endsWith('\n') ? '' : '\n';
  appendFileSync(
    file,
    `${prefix}# 認証用の鍵（開発用の乱数。共有・コミットしない。本番は Secrets Manager から注入する）\n${lines.join('\n')}\n`,
  );
}
console.log(`.env に追加した項目数：${lines.length}（値は表示しません）`);
