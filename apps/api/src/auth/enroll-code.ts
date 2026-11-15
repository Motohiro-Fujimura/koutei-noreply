/**
 * 第二要素の登録コード（SEC-001、ADR-003）。英数字16文字（紛らわしい I・O・0・1 を除く32種で約80ビット）。
 * DB には HMAC-SHA256 だけを保存し、平文は持たない。ログ・監査ログに出さない。
 */
import { randomInt } from 'node:crypto';
import { hmacSha256 } from './crypto.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ENROLL_CODE_LENGTH = 16;

export function generateEnrollmentCode(): string {
  let out = '';
  for (let i = 0; i < ENROLL_CODE_LENGTH; i++) out += ALPHABET.charAt(randomInt(ALPHABET.length));
  return out;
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
