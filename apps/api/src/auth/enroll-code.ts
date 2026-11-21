/**
 * 第二要素の登録コード（SEC-001、ADR-003）。英数字16文字（紛らわしい I・O・0・1 を除く32種で約80ビット）。
 * DB にはハッシュだけを保存し、平文は持たない。ログ・監査ログに出さない。
 *
 * 保存の方式は mfa_enroll_code_hash の値の形で区別する（列の追加は不要。SEC-107）。
 *  - HMAC 方式（アプリが発行する登録コード）：32 バイトの HMAC-SHA256。鍵は ENROLL_CODE_HMAC_KEY（アプリだけが持つ）。
 *  - SHA-256 方式（運用 CLI が発行する登録コード）：33 バイト。先頭 1 バイトが印（0x01）、続く 32 バイトが SHA-256。
 *    ops の CLI に HMAC の鍵を渡さずに済ませるため、鍵を使わない。鍵がない分、保存値から総当たりされうるので、
 *    コードは 128 ビット以上の乱数にする（generateStrongEnrollmentCode）。有効期限は 24 時間・1 回限り。
 */
import { createHash, randomInt } from 'node:crypto';
import { ENROLL_CODE_LENGTH, STRONG_ENROLL_CODE_LENGTH } from '@app/shared';
import { hmacSha256, safeEqual } from './crypto.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** 運用 CLI 用の長さ。32 種 × 26 文字 = 130 ビット（SHA-256 方式は鍵がないので 128 ビット以上にする。SEC-107）。 */
/** SHA-256 方式の印（保存値の先頭 1 バイト）。 */
export const SHA256_SCHEME_MARK = 0x01;

function randomCode(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET.charAt(randomInt(ALPHABET.length));
  return out;
}

export function generateEnrollmentCode(): string {
  return randomCode(ENROLL_CODE_LENGTH);
}

/** 運用 CLI 用：130 ビットの乱数。読み取りやすいよう 4 文字ずつハイフンで区切る（照合時は無視される）。 */
export function generateStrongEnrollmentCode(): string {
  return (randomCode(STRONG_ENROLL_CODE_LENGTH).match(/.{1,4}/g) ?? []).join('-');
}

/** 前後の空白・ハイフン・途中の空白を無視し、大文字小文字を区別しない（API 4.1 #6）。 */
export function normalizeEnrollmentCode(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\s\-‐‑–—]/gu, '')
    .toUpperCase();
}

/** 保存・照合用の HMAC（32 バイト）。入力は正規化してから渡す必要はない（ここで正規化する）。 */
export function hashEnrollmentCode(key: Buffer, code: string): Buffer {
  return hmacSha256(key, normalizeEnrollmentCode(code));
}

/** SHA-256 方式の保存値（33 バイト：印 + SHA-256）。鍵を使わない（運用 CLI 用。SEC-107）。 */
export function hashEnrollmentCodeSha256(code: string): Buffer {
  const digest = createHash('sha256').update(normalizeEnrollmentCode(code), 'utf8').digest();
  return Buffer.concat([Buffer.from([SHA256_SCHEME_MARK]), digest]);
}

/**
 * 保存値の方式を長さと印で見分けて照合する（定数時間）。どちらの方式にも当たらない形は常に不一致。
 * 既存の HMAC 方式（32 バイト）はそのまま使える。
 */
export function enrollmentCodeMatches(key: Buffer, code: string, stored: Uint8Array): boolean {
  const buf = Buffer.from(stored);
  if (buf.length === 32) return safeEqual(hashEnrollmentCode(key, code), buf);
  if (buf.length === 33 && buf[0] === SHA256_SCHEME_MARK) {
    return safeEqual(hashEnrollmentCodeSha256(code), buf);
  }
  return false;
}
