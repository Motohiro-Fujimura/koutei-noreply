import { describe, expect, it } from 'vitest';
import { messages } from '../messages';
import {
  generatePassword,
  newPasswordError,
  passwordCodeMessage,
  passwordConditions,
} from './password';

const m = messages.auth.password;

describe('パスワードの条件（共有の規則と同じ）', () => {
  it('短い・長い・英数なし・ID と同じ', () => {
    expect(newPasswordError('abc1234')).toBe(m.tooShort(7));
    expect(newPasswordError('a1'.repeat(65))).toBe(m.tooLong);
    expect(newPasswordError('abcdefghijklmn')).toBe(m.needsKinds);
    expect(newPasswordError('Taro-login-001', 'taro-login-001')).toBe(m.sameAsId);
    expect(newPasswordError('Abcdefgh1234')).toBeUndefined();
  });

  it('NFKC の後で数える：全角の英数字は半角として扱い、日本語の文字は英字に数えない', () => {
    expect(newPasswordError('ＡＢＣＤＥＦＧＨＩＪＫ１')).toBeUndefined();
    expect(newPasswordError('あいうえおかきくけこさ1')).toBe(m.needsKinds);
  });

  it('条件の一覧（ID を渡すと「ID と同じでない」も出る）', () => {
    const c = passwordConditions('abc', 'taro');
    expect(c.map((x) => [x.id, x.ok])).toEqual([
      ['length', false],
      ['kinds', false],
      ['notId', true],
    ]);
    expect(passwordConditions('abc').map((x) => x.id)).toEqual(['length', 'kinds']);
  });

  it('サーバーのコード → 文言（初回は「現在と同じ」を「初期パスワードと同じ」に読み替える）', () => {
    expect(passwordCodeMessage('PASSWORD_SAME_AS_CURRENT', { initial: true })).toBe(
      m.sameAsInitial,
    );
    expect(passwordCodeMessage('PASSWORD_SAME_AS_CURRENT')).toBe(m.sameAsCurrent);
    expect(passwordCodeMessage('PASSWORD_TOO_COMMON')).toBe(m.tooCommon);
    expect(passwordCodeMessage('PASSWORD_BREACHED')).toBe(m.breached);
    expect(passwordCodeMessage('UNKNOWN')).toBeUndefined();
  });

  it('自動生成：16文字・英字と数字を含み・紛らわしい文字を含まない・毎回違う', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const p = generatePassword();
      expect(p).toHaveLength(16);
      expect(newPasswordError(p)).toBeUndefined();
      expect(p).not.toMatch(/[Il1O0o]/);
      seen.add(p);
    }
    expect(seen.size).toBe(50);
  });
});
