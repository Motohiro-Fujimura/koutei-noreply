import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  builtinCommonPasswords,
  isCommonPassword,
  loadCommonPasswords,
} from './common-passwords.js';
import { createPasswordPolicy } from './password-policy.js';
import { createPwnedChecker } from './pwned.js';

const common = builtinCommonPasswords();
const never = () => Promise.resolve(false);
const policy = createPasswordPolicy({ commonPasswords: common, pwned: never });

const requestUrl = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const codesOf = async (
  password: string,
  extra: { loginId?: string; currentPassword?: string } = {},
) => (await policy.check({ field: 'newPassword', password, ...extra })).map((e) => e.code);

describe('パスワードの規則（DES-050 (8)）', () => {
  it('12文字・英字と数字を含む（境界）：11文字は短い、12文字は通る、128文字は通る、129文字は長い', async () => {
    expect(await codesOf('Abcdefghi12')).toEqual(['PASSWORD_TOO_SHORT']);
    expect(await codesOf('Abcdefghij12')).toEqual([]);
    expect(await codesOf(`A1${'x'.repeat(126)}`)).toEqual([]);
    expect(await codesOf(`A1${'x'.repeat(127)}`)).toEqual(['PASSWORD_TOO_LONG']);
  });

  it('英字だけ・数字だけは PASSWORD_NEEDS_LETTER_AND_DIGIT', async () => {
    expect(await codesOf('Abcdefghijkl')).toEqual(['PASSWORD_NEEDS_LETTER_AND_DIGIT']);
    expect(await codesOf('123456789012')).toEqual(['PASSWORD_NEEDS_LETTER_AND_DIGIT']);
  });

  it('NFKC の後に判定する：全角の英数字は半角として数え、かな・漢字は英字に数えない', async () => {
    expect(await codesOf('Ｋａｒｉｔｏｒｅ２０２６ｘ')).toEqual([]);
    expect(await codesOf('あいうえおかきくけこさし１２')).toEqual([
      'PASSWORD_NEEDS_LETTER_AND_DIGIT',
    ]);
    // かなを含んでいても、ASCII の英字と数字があれば使える
    expect(await codesOf('あいうえおかきくけこA1')).toEqual([]);
  });

  it('ログイン ID と同じ（大文字小文字を区別しない）は拒否', async () => {
    expect(await codesOf('Taro-Yamada-01', { loginId: 'taro-yamada-01' })).toContain(
      'PASSWORD_SAME_AS_LOGIN_ID',
    );
  });

  it('現在のパスワード（初期パスワード）と同じは拒否。全角と半角の違いだけでも同じ', async () => {
    expect(await codesOf('Initial-Pass-0001', { currentPassword: 'Initial-Pass-0001' })).toEqual([
      'PASSWORD_SAME_AS_CURRENT',
    ]);
    expect(await codesOf('Initial-Pass-0001', { currentPassword: 'Ｉnitial-Pass-0001' })).toEqual([
      'PASSWORD_SAME_AS_CURRENT',
    ]);
    expect(await codesOf('Initial-Pass-0002', { currentPassword: 'Initial-Pass-0001' })).toEqual(
      [],
    );
  });

  it('よく使われる一覧：password1234 を含み、大文字小文字・全角でも拒否する', async () => {
    expect(isCommonPassword(common, 'password1234')).toBe(true);
    expect(await codesOf('password1234')).toEqual(['PASSWORD_TOO_COMMON']);
    expect(await codesOf('PassWord1234')).toEqual(['PASSWORD_TOO_COMMON']);
    expect(await codesOf('ｐａｓｓｗｏｒｄ１２３４')).toEqual(['PASSWORD_TOO_COMMON']);
    expect(await codesOf('Qwerty123456')).toEqual(['PASSWORD_TOO_COMMON']);
  });

  it('複数の違反は同時に返す', async () => {
    expect(await codesOf('abc')).toEqual(['PASSWORD_TOO_SHORT', 'PASSWORD_NEEDS_LETTER_AND_DIGIT']);
  });

  it('違反の項目名とメッセージ（条件を具体的に書く）', async () => {
    const [e] = await policy.check({ field: 'initialPassword', password: 'short1' });
    expect(e).toMatchObject({ field: 'initialPassword', code: 'PASSWORD_TOO_SHORT' });
    expect(e?.message).toContain('12文字');
  });

  it('assertAcceptable は違反があれば 400 VALIDATION_FAILED（errors 付き）、なければ何もしない', async () => {
    await expect(
      policy.assertAcceptable({ field: 'newPassword', password: 'short1' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ code: 'PASSWORD_TOO_SHORT' }],
    });
    await expect(
      policy.assertAcceptable({ field: 'newPassword', password: 'Abcdefghij12' }),
    ).resolves.toBeUndefined();
  });

  it('漏えい照会は、ほかの違反がないときだけ呼ぶ。漏えい済みは PASSWORD_BREACHED', async () => {
    const pwned = vi.fn(() => Promise.resolve(true));
    const p = createPasswordPolicy({ commonPasswords: common, pwned });
    expect((await p.check({ field: 'f', password: 'short1' })).map((e) => e.code)).toEqual([
      'PASSWORD_TOO_SHORT',
    ]);
    expect(pwned).not.toHaveBeenCalled();
    expect((await p.check({ field: 'f', password: 'Abcdefghij12' })).map((e) => e.code)).toEqual([
      'PASSWORD_BREACHED',
    ]);
    expect(pwned).toHaveBeenCalledTimes(1);
  });
});

describe('よく使われる一覧のファイル追加', () => {
  it('COMMON_PASSWORDS_FILE の内容（1行1件。空行・CRLF・全角・大文字）を足す', () => {
    const dir = mkdtempSync(join(tmpdir(), 'common-'));
    try {
      const file = join(dir, 'list.txt');
      writeFileSync(file, 'Zebra-Crossing-9\r\n\r\n  ＡＢＣ１２３ｘｙｚ９８７  \n', 'utf8');
      const set = loadCommonPasswords(file);
      expect(isCommonPassword(set, 'zebra-crossing-9')).toBe(true);
      expect(isCommonPassword(set, 'abc123xyz987')).toBe(true);
      expect(isCommonPassword(set, 'password1234')).toBe(true); // 組み込みも残る
      expect(set.has('')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ファイルが読めなければ例外（起動時に気づく）', () => {
    expect(() => loadCommonPasswords(join(tmpdir(), 'no-such-file-xyz.txt'))).toThrow();
  });
});

describe('漏えいパスワードの照会（Pwned Passwords。ADR-003）', () => {
  const sha1 = (s: string) => createHash('sha1').update(s).digest('hex').toUpperCase();
  const PW = 'Correct-Horse-1234';
  const warn = vi.fn();
  const base = { enabled: true, baseUrl: 'https://pwned.example/range/', logger: { warn } };

  it('先頭5文字だけを送り、Add-Padding を付ける。一致（件数1以上）なら true', async () => {
    const digest = sha1(PW);
    const fetchImpl = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      expect(requestUrl(url)).toBe(`https://pwned.example/range/${digest.slice(0, 5)}`);
      expect(requestUrl(url)).not.toContain(digest.slice(5));
      expect((init?.headers as Record<string, string>)['Add-Padding']).toBe('true');
      return Promise.resolve(
        new Response(`0000000000000000000000000000000000A:0\r\n${digest.slice(5)}:37\r\nFFF:2`),
      );
    });
    const check = createPwnedChecker({ ...base, fetchImpl: fetchImpl });
    expect(await check(PW)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('埋め草（件数 0）の行は一致に数えない。一覧になければ false', async () => {
    const digest = sha1(PW);
    const check = createPwnedChecker({
      ...base,
      fetchImpl: () => Promise.resolve(new Response(`${digest.slice(5)}:0\nABC:5`)),
    });
    expect(await check(PW)).toBe(false);
  });

  it('NFKC 正規化してからハッシュする（全角と半角は同じ）', async () => {
    const digest = sha1('ABCDEF1234567');
    const check = createPwnedChecker({
      ...base,
      fetchImpl: () => Promise.resolve(new Response(`${digest.slice(5)}:3`)),
    });
    expect(await check('ＡＢＣＤＥＦ１２３４５６７')).toBe(true);
  });

  it('無効のときは通信しない', async () => {
    const fetchImpl = vi.fn();
    const check = createPwnedChecker({
      ...base,
      enabled: false,
      fetchImpl: fetchImpl,
    });
    expect(await check(PW)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('失敗（ネットワーク・HTTP エラー）は認める（false）。警告ログを残し、ハッシュ・パスワードを出さない', async () => {
    warn.mockClear();
    for (const fetchImpl of [
      () => Promise.reject(new Error('boom')),
      () => Promise.resolve(new Response('x', { status: 503 })),
    ]) {
      const check = createPwnedChecker({
        ...base,
        fetchImpl: fetchImpl,
      });
      expect(await check(PW)).toBe(false);
    }
    expect(warn).toHaveBeenCalledTimes(2);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(PW);
    expect(logged).not.toContain(sha1(PW).slice(0, 5));
  });

  it('2秒を超える応答は打ち切って認める（時間切れ）', async () => {
    warn.mockClear();
    const slow = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const check = createPwnedChecker({ ...base, fetchImpl: slow, timeoutMs: 20 });
    expect(await check(PW)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
