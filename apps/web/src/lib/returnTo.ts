/**
 * ログイン後の戻り先の検証（SEC-016、設計 5.14）。
 * `/` で始まり `//`・`/\` で始まらない、アプリ内のパスだけを受け付ける。それ以外はダッシュボード。
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value) return '/';
  if (!value.startsWith('/')) return '/';
  if (value.startsWith('//') || value.startsWith('/\\')) return '/';
  // 制御文字・改行・バックスラッシュを含むものは受け付けない
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return '/';
  return value;
}
