import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  needsReencrypt,
  type TotpKeyring,
} from './crypto.js';
import { loadCommonPasswords } from './common-passwords.js';

const key1 = Buffer.alloc(32, 1);
const ring: TotpKeyring = { keys: new Map([[1, key1]]), currentKeyId: 1 };
const USER = '0b7e9a4e-2f2c-4b6f-9d0a-6f0f1f1b7a11';

// [TC-C02] 暗号・よく使われるパスワードの一覧の境界・異常系
describe('TOTP の秘密の暗号（境界・異常系）', () => {
  it('[TC-C02a] needsReencrypt：短すぎる値は false。鍵 ID が同じなら false、違えば true', () => {
    expect(needsReencrypt(Buffer.alloc(0), 1)).toBe(false);
    expect(needsReencrypt(Buffer.alloc(1), 1)).toBe(false);
    const blob = encryptTotpSecret(Buffer.from('secret-secret-secret!'), USER, ring);
    expect(needsReencrypt(blob, 1)).toBe(false);
    expect(needsReencrypt(blob, 2)).toBe(true);
  });

  it('[TC-C02b] 形式の版が違う・短すぎる・鍵 ID が無い値は復号できない', () => {
    const blob = encryptTotpSecret(Buffer.from('secret-secret-secret!'), USER, ring);
    expect(() => decryptTotpSecret(blob.subarray(0, 10), USER, ring)).toThrow('形式');
    const badVersion = Buffer.from(blob);
    badVersion[0] = 99;
    expect(() => decryptTotpSecret(badVersion, USER, ring)).toThrow('形式');
    const unknownKey = Buffer.from(blob);
    unknownKey[1] = 7;
    expect(() => decryptTotpSecret(unknownKey, USER, ring)).toThrow('暗号鍵');
    expect(() => decryptTotpSecret(blob, 'other-user', ring)).toThrow();
  });
});

describe('よく使われるパスワードの一覧（ファイル）', () => {
  it('[TC-C02c] ファイルの空行・前後の空白・CRLF を無視して足す。ファイルが無ければ例外', () => {
    const dir = mkdtempSync(join(tmpdir(), 'koutei-cp-'));
    const file = join(dir, 'list.txt');
    writeFileSync(file, 'Zq9-unique-entry\r\n\r\n   \r\n  Another-Unique-9  \r\n');
    try {
      const set = loadCommonPasswords(file);
      const base = loadCommonPasswords();
      expect(set.size).toBe(base.size + 2);
      // 中身：前後の空白を除き、小文字にそろえて入っている。空行は入らない
      expect(set.has('zq9-unique-entry')).toBe(true);
      expect(set.has('another-unique-9')).toBe(true);
      expect(set.has('')).toBe(false);
      expect(() => loadCommonPasswords(join(dir, 'none.txt'))).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
