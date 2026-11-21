import { describe, expect, it } from 'vitest';
import { ENROLL_CODE_LENGTH, STRONG_ENROLL_CODE_LENGTH } from '@app/shared';
import {
  enrollmentCodeMatches,
  generateEnrollmentCode,
  generateStrongEnrollmentCode,
  hashEnrollmentCode,
  hashEnrollmentCodeSha256,
  normalizeEnrollmentCode,
} from './enroll-code.js';

const KEY = Buffer.alloc(32, 0x22);
const OTHER_KEY = Buffer.alloc(32, 0x23);

describe('登録コードの生成', () => {
  it('アプリ用は 16 文字、運用 CLI 用は 130 ビット（26 文字）を 4 文字ずつハイフンで区切る', () => {
    expect(generateEnrollmentCode()).toMatch(new RegExp(`^[A-HJ-NP-Z2-9]{${ENROLL_CODE_LENGTH}}$`));
    const strong = generateStrongEnrollmentCode();
    expect(strong).toMatch(/^(?:[A-HJ-NP-Z2-9]{4}-){6}[A-HJ-NP-Z2-9]{2}$/);
    expect(normalizeEnrollmentCode(strong)).toHaveLength(STRONG_ENROLL_CODE_LENGTH);
    expect(STRONG_ENROLL_CODE_LENGTH * Math.log2(32)).toBeGreaterThanOrEqual(128);
    expect(generateStrongEnrollmentCode()).not.toBe(strong);
  });
});

describe('enrollmentCodeMatches（保存値の形で方式を見分ける。SEC-107）', () => {
  it('HMAC 方式（32 バイト）：既存の保存値のまま照合できる。鍵が違えば不一致', () => {
    const stored = hashEnrollmentCode(KEY, 'ABCD2345EFGH6789');
    expect(stored).toHaveLength(32);
    expect(enrollmentCodeMatches(KEY, ' abcd-2345-efgh-6789 ', stored)).toBe(true);
    expect(enrollmentCodeMatches(OTHER_KEY, 'ABCD2345EFGH6789', stored)).toBe(false);
    expect(enrollmentCodeMatches(KEY, 'ABCD2345EFGH6780', stored)).toBe(false);
  });

  it('SHA-256 方式（33 バイト・先頭 0x01）：鍵に依らず照合できる。ハイフン・大小・空白は無視', () => {
    const code = generateStrongEnrollmentCode();
    const stored = hashEnrollmentCodeSha256(code);
    expect(stored).toHaveLength(33);
    expect(stored[0]).toBe(1);
    expect(enrollmentCodeMatches(KEY, code, stored)).toBe(true);
    expect(enrollmentCodeMatches(OTHER_KEY, ` ${code.toLowerCase()} `, stored)).toBe(true);
    expect(enrollmentCodeMatches(KEY, normalizeEnrollmentCode(code), stored)).toBe(true);
    const wrong = `${code.slice(0, -1)}${code.endsWith('A') ? 'B' : 'A'}`;
    expect(enrollmentCodeMatches(KEY, wrong, stored)).toBe(false);
  });

  it('方式をまたいだ照合はしない（HMAC の保存値に SHA-256 の値を、SHA-256 の保存値に HMAC を出しても通らない）', () => {
    const code = 'ABCD2345EFGH6789';
    expect(enrollmentCodeMatches(KEY, code, hashEnrollmentCodeSha256(code))).toBe(true); // 同じコードなら、その方式で通る
    const hmacStored = hashEnrollmentCode(KEY, code);
    // 33 バイトの印つきの値の先頭を落とした 32 バイトの SHA-256 は、HMAC 方式としては不一致
    const bare = hashEnrollmentCodeSha256(code).subarray(1);
    expect(enrollmentCodeMatches(KEY, code, bare)).toBe(false);
    expect(enrollmentCodeMatches(KEY, code, hmacStored)).toBe(true);
  });

  it('知らない形（印が違う・長さが違う・空）は、常に不一致', () => {
    const code = 'ABCD2345EFGH6789';
    const sha = hashEnrollmentCodeSha256(code);
    const badMark = Buffer.from(sha);
    badMark[0] = 2;
    expect(enrollmentCodeMatches(KEY, code, badMark)).toBe(false);
    expect(enrollmentCodeMatches(KEY, code, Buffer.concat([sha, Buffer.from([0])]))).toBe(false);
    expect(enrollmentCodeMatches(KEY, code, Buffer.alloc(31))).toBe(false);
    expect(enrollmentCodeMatches(KEY, code, Buffer.alloc(0))).toBe(false);
  });
});
