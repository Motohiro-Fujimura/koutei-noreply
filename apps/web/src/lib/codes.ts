/** 確認コード・登録コードの入力の正規化（設計 7.2・7.3）。 */
import { ENROLL_CODE_LENGTH, STRONG_ENROLL_CODE_LENGTH } from '../shared';

/** 全角数字を半角に直し、空白・ハイフンを除く */
export function normalizeTotpCode(value: string): string {
  return value.normalize('NFKC').replace(/[\s-]/g, '');
}

export function isTotpCode(value: string): boolean {
  return /^[0-9]{6}$/.test(value);
}

/** ハイフン・空白を除き、大文字にする（サーバーは大文字小文字を区別しない） */
export function normalizeEnrollmentCode(value: string): string {
  // サーバーと同じ。メール・チャットで自動的に変わるダッシュ類（‐‑–—）も除く（RV1-012）
  return value
    .normalize('NFKC')
    .replace(/[\s\-‐‑–—]/gu, '')
    .toUpperCase();
}

export function isEnrollmentCode(value: string): boolean {
  // 16文字（画面発行）または26文字（運用 CLI 発行）。ハイフン・空白は正規化で除いてある（RV7-014）
  return (
    /^[A-Z0-9]+$/.test(value) &&
    (value.length === ENROLL_CODE_LENGTH || value.length === STRONG_ENROLL_CODE_LENGTH)
  );
}

/** 4文字ずつ区切る（表示用） */
export function groupBy4(value: string, separator = ' '): string {
  return value.replace(/(.{4})(?=.)/g, `$1${separator}`);
}
