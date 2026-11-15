import { describe, expect, it } from 'vitest';
import {
  base32Encode,
  decryptTotpSecret,
  encryptTotpSecret,
  hmacSha256,
  randomToken,
  safeEqual,
  sha256,
  type TotpKeyring,
} from './crypto.js';

const key1 = Buffer.alloc(32, 1);
const key2 = Buffer.alloc(32, 2);
const ring: TotpKeyring = {
  keys: new Map([
    [1, key1],
    [2, key2],
  ]),
  currentKeyId: 1,
};
const USER = '0b7e9a4e-2f2c-4b6f-9d0a-6f0f1f1b7a11';

describe('ハッシュ・HMAC・乱数', () => {
  it('sha256 は 32 バイト、hmac は鍵で変わる', () => {
    expect(sha256('abc')).toHaveLength(32);
    expect(Buffer.from(sha256('abc')).toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(hmacSha256(key1, 'x').equals(hmacSha256(key2, 'x'))).toBe(false);
    expect(hmacSha256(key1, 'x').equals(hmacSha256(key1, 'x'))).toBe(true);
  });

  it('randomToken は 256 bit の base64url（43 文字）で、毎回違う', () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });

  it('safeEqual は同じ値だけ true。長さが違っても例外にならない', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', 'a')).toBe(false);
    expect(safeEqual(Buffer.from('x'), 'x')).toBe(true);
  });
});

describe('base32（RFC 4648 のテストベクトル）', () => {
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ])('%s → %s', (input, expected) => {
    expect(base32Encode(Buffer.from(input))).toBe(expected);
  });

  it('160 bit の秘密は 32 文字', () => {
    expect(base32Encode(Buffer.alloc(20, 0xff))).toHaveLength(32);
  });
});

describe('TOTP の秘密の暗号化（AES-256-GCM。データ編 2.2.1）', () => {
  const secret = Buffer.from('12345678901234567890');

  it('形式は [形式1][鍵ID1][nonce12][暗号文20][タグ16]＝50 バイトで、往復できる', () => {
    const blob = encryptTotpSecret(secret, USER, ring);
    expect(blob).toHaveLength(50);
    expect(blob[0]).toBe(1);
    expect(blob[1]).toBe(1);
    expect(decryptTotpSecret(blob, USER, ring).equals(secret)).toBe(true);
  });

  it('毎回違う nonce で暗号化する（同じ秘密でも暗号文が違う）。平文を含まない', () => {
    const a = encryptTotpSecret(secret, USER, ring);
    const b = encryptTotpSecret(secret, USER, ring);
    expect(a.equals(b)).toBe(false);
    expect(a.includes(secret)).toBe(false);
  });

  it('別の利用者 ID（AAD）では復号できない', () => {
    const blob = encryptTotpSecret(secret, USER, ring);
    expect(() => decryptTotpSecret(blob, '00000000-0000-4000-8000-000000000000', ring)).toThrow();
  });

  it('改ざん（暗号文・タグ・nonce の1ビット）を検出する', () => {
    const blob = encryptTotpSecret(secret, USER, ring);
    for (const i of [2, 14, 30, 49]) {
      const bad = Buffer.from(blob);
      bad[i] = (bad[i] ?? 0) ^ 1;
      expect(() => decryptTotpSecret(bad, USER, ring), `byte ${i}`).toThrow();
    }
  });

  it('鍵の更新：古い鍵 ID の暗号文も、鍵の一覧に残っていれば復号できる。新しい暗号化は現在の鍵 ID', () => {
    const old = encryptTotpSecret(secret, USER, ring);
    const rotated: TotpKeyring = { ...ring, currentKeyId: 2 };
    expect(decryptTotpSecret(old, USER, rotated).equals(secret)).toBe(true);
    expect(encryptTotpSecret(secret, USER, rotated)[1]).toBe(2);
  });

  it('鍵がない・形式違い・短すぎるときは例外（メッセージに値を含めない）', () => {
    const blob = encryptTotpSecret(secret, USER, ring);
    const noKey: TotpKeyring = { keys: new Map([[2, key2]]), currentKeyId: 2 };
    expect(() => decryptTotpSecret(blob, USER, noKey)).toThrow('暗号鍵がありません');
    expect(() => decryptTotpSecret(Buffer.alloc(10), USER, ring)).toThrow('形式');
    const wrongVersion = Buffer.from(blob);
    wrongVersion[0] = 9;
    expect(() => decryptTotpSecret(wrongVersion, USER, ring)).toThrow('形式');
    expect(() => encryptTotpSecret(secret, USER, { ...ring, currentKeyId: 9 })).toThrow();
    try {
      decryptTotpSecret(blob, 'x', ring);
    } catch (e) {
      expect((e as Error).message).not.toContain(secret.toString('hex'));
    }
  });
});
