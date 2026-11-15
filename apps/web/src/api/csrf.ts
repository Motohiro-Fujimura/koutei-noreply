/**
 * CSRF トークンはメモリ上にだけ置く（localStorage 等に保存しない。設計 16章-8）。
 * 値は GET /auth/session（ログイン）の応答の csrfToken。
 */
let token: string | null = null;

export function setCsrfToken(value: string | null): void {
  token = value;
}

export function getCsrfToken(): string | null {
  return token;
}
