/**
 * 「よく使われるパスワード」の一覧（ADR-003、データ編 2.12(8)）。小文字にして照合する。
 *
 * 組み込みのこの一覧（定番の語×定番の末尾の組み合わせと、キーボード配列）に Pwned Passwords の照会を足したものを
 * 基準とする（SEC-054 / RV7-019、発注者の決定 2026-11-21）。環境変数 COMMON_PASSWORDS_FILE に1行1件の
 * ファイルを指定すると、これに足して使える任意の追加（コードの変更は要らない）。
 * 12文字未満・英字か数字だけのものは、パスワードの規則で先に拒否されるため、ここには入れない。
 */
import { readFileSync } from 'node:fs';

const BASES = [
  'password',
  'passw0rd',
  'p@ssw0rd',
  'qwerty',
  'qwertyuiop',
  'welcome',
  'administrator',
  'admin',
  'letmein',
  'iloveyou',
  'monkey',
  'dragon',
  'master',
  'sunshine',
  'princess',
  'football',
  'baseball',
  'superman',
  'trustno1',
  'changeme',
  'abcdefgh',
  'login',
  'secret',
  'computer',
  'internet',
  'service',
  'company',
  'system',
  'kanri',
  'nihon',
];

const SUFFIXES = [
  '1234',
  '12345',
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  '2020',
  '2021',
  '2022',
  '2023',
  '2024',
  '2025',
  '2026',
  '!',
  '!!',
  '@123',
  '#123',
  '123!',
  '1',
  '11',
  '111',
  '000',
  '0000',
  '00000000',
  '1111',
  '11111111',
  '4321',
  '987654321',
  'abc123',
];

const LITERALS = [
  '1q2w3e4r5t6y',
  '1q2w3e4r5t6y7u',
  '1qaz2wsx3edc',
  '1qaz2wsx3edc4rfv',
  'qwertyuiop12',
  'qwertyuiop1234',
  'asdfghjkl1234',
  'zxcvbnm12345',
  'q1w2e3r4t5y6',
  'qazwsxedc123',
  'abcdefghijk1',
  'abcdefg123456',
  'abcd12345678',
  'a1b2c3d4e5f6',
  'a1b2c3d4e5f6g7',
  '123456789abc',
  '123456abcdef',
  'abc123456789',
  'iloveyou1234',
  'letmein12345',
  'trustno12345',
  'welcome12345',
  'administrator1',
  'administrator123',
  'passwordpassword1',
  'password1password',
  'changeme1234',
  'changeme12345',
];

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase();
}

/** 同梱の一覧（組み込み）。 */
export function builtinCommonPasswords(): Set<string> {
  const set = new Set<string>();
  for (const base of BASES) for (const suffix of SUFFIXES) set.add(normalize(base + suffix));
  for (const literal of LITERALS) set.add(normalize(literal));
  return set;
}

/** 組み込みの一覧に、ファイル（1行1件）の内容を足す。ファイルが読めなければ例外（起動時に気づけるように）。 */
export function loadCommonPasswords(file?: string): Set<string> {
  const set = builtinCommonPasswords();
  if (file === undefined) return set;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const entry = normalize(line.trim());
    if (entry !== '') set.add(entry);
  }
  return set;
}

export function isCommonPassword(set: ReadonlySet<string>, password: string): boolean {
  return set.has(normalize(password));
}
