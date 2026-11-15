import { describe, expect, it } from 'vitest';
import { base32Encode } from './crypto.js';
import {
  generateEnrollmentCode,
  hashEnrollmentCode,
  normalizeEnrollmentCode,
} from './enroll-code.js';
import {
  buildOtpauthUri,
  generateTotpSecret,
  matchTotp,
  stepAt,
  totpCodeForStep,
  TOTP_SECRET_BYTES,
} from './totp.js';

// RFC 6238 付録 B（SHA-1、秘密＝"12345678901234567890"）。8桁の期待値の下6桁。
const RFC_SECRET = Buffer.from('12345678901234567890');
const RFC_VECTORS: [number, string][] = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
  [20000000000, '353130'],
];

describe('TOTP（RFC 6238）', () => {
  it.each(RFC_VECTORS)('時刻 %i 秒のコードは %s（RFC のテストベクトル）', (seconds, expected) => {
    expect(totpCodeForStep(RFC_SECRET, stepAt(seconds * 1000))).toBe(expected);
  });

  it('区間は30秒単位', () => {
    expect(stepAt(0)).toBe(0);
    expect(stepAt(29_999)).toBe(0);
    expect(stepAt(30_000)).toBe(1);
  });

  describe('matchTotp（前後1区間を許容）', () => {
    const now = 1_700_000_000_000;
    const cur = stepAt(now);
    it('現在・1区間前・1区間後は受理し、区間番号を返す', () => {
      expect(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, cur), now)).toBe(cur);
      expect(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, cur - 1), now)).toBe(cur - 1);
      expect(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, cur + 1), now)).toBe(cur + 1);
    });
    it('2区間以上ずれたコード・空は null', () => {
      expect(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, cur - 2), now)).toBeNull();
      expect(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, cur + 2), now)).toBeNull();
      expect(matchTotp(RFC_SECRET, '', now)).toBeNull();
    });
    it('別の秘密のコードは受理しない', () => {
      const other = generateTotpSecret();
      expect(matchTotp(RFC_SECRET, totpCodeForStep(other, cur), now)).toBeNull();
    });
  });

  it('秘密は 160 bit の乱数で毎回違う', () => {
    const a = generateTotpSecret();
    expect(a).toHaveLength(TOTP_SECRET_BYTES);
    expect(a.equals(generateTotpSecret())).toBe(false);
  });

  it('otpauth URI：issuer・algorithm・digits・period・base32 の秘密を含み、アカウント名をエスケープする', () => {
    const uri = buildOtpauthUri(RFC_SECRET, 'admin one@example');
    const u = new URL(uri);
    expect(u.protocol).toBe('otpauth:');
    expect(u.hostname).toBe('totp');
    expect(decodeURIComponent(u.pathname)).toBe('/工程管理システム:admin one@example');
    expect(u.searchParams.get('secret')).toBe(base32Encode(RFC_SECRET));
    expect(u.searchParams.get('issuer')).toBe('工程管理システム');
    expect(u.searchParams.get('algorithm')).toBe('SHA1');
    expect(u.searchParams.get('digits')).toBe('6');
    expect(u.searchParams.get('period')).toBe('30');
    expect(uri).not.toContain(' ');
  });
});

describe('登録コード（SEC-001）', () => {
  it('英数字16文字、紛らわしい文字（I・O・0・1）を含まず、毎回違う', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const c = generateEnrollmentCode();
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
      seen.add(c);
    }
    expect(seen.size).toBe(200);
  });

  it('入力の空白・ハイフン・全角・小文字を同じ値として扱う', () => {
    expect(normalizeEnrollmentCode(' abcd-efgh-jkmn-pqrs ')).toBe('ABCDEFGHJKMNPQRS');
    expect(normalizeEnrollmentCode('ＡＢＣＤ－ＥＦＧＨ')).toBe('ABCDEFGH');
    expect(normalizeEnrollmentCode('ab cd')).toBe('ABCD');
  });

  it('HMAC は32バイトで、表記ゆれに関わらず同じ。鍵が違えば違う', () => {
    const k1 = Buffer.alloc(32, 1);
    const k2 = Buffer.alloc(32, 2);
    const h = hashEnrollmentCode(k1, 'ABCD-EFGH-JKMN-PQRS');
    expect(h).toHaveLength(32);
    expect(h.equals(hashEnrollmentCode(k1, 'abcdefghjkmnpqrs'))).toBe(true);
    expect(h.equals(hashEnrollmentCode(k2, 'abcdefghjkmnpqrs'))).toBe(false);
    expect(h.equals(hashEnrollmentCode(k1, 'abcdefghjkmnpqrt'))).toBe(false);
  });
});
