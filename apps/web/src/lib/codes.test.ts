import { describe, expect, it } from 'vitest';
import {
  groupBy4,
  isEnrollmentCode,
  isTotpCode,
  normalizeEnrollmentCode,
  normalizeTotpCode,
} from './codes';

describe('コードの正規化', () => {
  it('確認コード：全角数字・空白・ハイフンを直す', () => {
    expect(normalizeTotpCode('１２３ ４５６')).toBe('123456');
    expect(normalizeTotpCode('123-456')).toBe('123456');
    expect(isTotpCode('123456')).toBe(true);
    expect(isTotpCode('12345')).toBe(false);
    expect(isTotpCode('12345a')).toBe(false);
  });

  it('登録コード：ハイフン・空白を除き大文字にする。16文字の英数字だけ有効', () => {
    expect(normalizeEnrollmentCode(' abcd-efgh-jklm-npqr ')).toBe('ABCDEFGHJKLMNPQR');
    expect(isEnrollmentCode('ABCDEFGHJKLMNPQR')).toBe(true);
    expect(isEnrollmentCode('ABCDEFGHJKLMNPQ')).toBe(false);
    expect(isEnrollmentCode('ABCDEFGHJKLMNPQ!')).toBe(false);
  });

  it('登録コード：Unicode のハイフン類（‐ ‑ – —）も除く（サーバーと同じ）', () => {
    expect(normalizeEnrollmentCode('abcd‐efgh‑jklm–npqr')).toBe('ABCDEFGHJKLMNPQR');
    expect(normalizeEnrollmentCode('ABCD—EFGH—JKLM—NPQR')).toBe('ABCDEFGHJKLMNPQR');
    expect(isEnrollmentCode(normalizeEnrollmentCode('ABCD‐EFGH‐JKLM‐NPQR'))).toBe(true);
  });

  it('4文字ずつ区切る', () => {
    expect(groupBy4('ABCDEFGHIJKLMNOP')).toBe('ABCD EFGH IJKL MNOP');
    expect(groupBy4('ABCDEFGHJKLMNPQR', '-')).toBe('ABCD-EFGH-JKLM-NPQR');
    expect(groupBy4('ABCDE')).toBe('ABCD E');
  });
});
