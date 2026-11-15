/**
 * TOTP（RFC 6238。SHA-1・30秒・6桁）。認証アプリ（Google Authenticator など）との互換のため SHA-1 を使う。
 * 前後 1 区間（±30秒）を許容し、受理した区間番号は呼び出し側が条件付き更新で記録する（再利用の拒否）。
 */
import { createHmac, randomBytes } from 'node:crypto';
import { TOTP } from '@app/shared';
import { base32Encode, safeEqual } from './crypto.js';

/** 秘密は 160 bit（RFC 4226 の推奨）。 */
export const TOTP_SECRET_BYTES = 20;

export function generateTotpSecret(): Buffer {
  return randomBytes(TOTP_SECRET_BYTES);
}

export function stepAt(nowMs: number): number {
  return Math.floor(nowMs / 1000 / TOTP.periodSeconds);
}

/** HOTP（RFC 4226）の動的切り詰め。 */
export function totpCodeForStep(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    (((mac[offset + 1] ?? 0) & 0xff) << 16) |
    (((mac[offset + 2] ?? 0) & 0xff) << 8) |
    ((mac[offset + 3] ?? 0) & 0xff);
  return String(binary % 10 ** TOTP.digits).padStart(TOTP.digits, '0');
}

/**
 * コードが前後 1 区間のどれかに一致すれば、その区間番号を返す（一致なしは null）。
 * すべての区間を同じ回数だけ比べ、どこで一致したかを時間から推測させない。
 * 複数の区間が一致する（同じコードが偶然並ぶ）場合は、新しい方を返す。
 */
export function matchTotp(secret: Buffer, code: string, nowMs: number): number | null {
  const current = stepAt(nowMs);
  let matched: number | null = null;
  for (let step = current - TOTP.window; step <= current + TOTP.window; step++) {
    if (safeEqual(totpCodeForStep(secret, step), code)) matched = step;
  }
  return matched;
}

/** QR コードにする URI（API 4.1 #6）。QR の描画は画面のブラウザ内で行い、外部に送らない（SEC-017）。 */
export function buildOtpauthUri(secret: Buffer, accountName: string): string {
  const issuer = encodeURIComponent(TOTP.issuer);
  const label = `${issuer}:${encodeURIComponent(accountName)}`;
  const query = new URLSearchParams({
    secret: base32Encode(secret),
    issuer: TOTP.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP.digits),
    period: String(TOTP.periodSeconds),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}
