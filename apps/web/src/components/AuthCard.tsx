import type { ReactNode } from 'react';

/** ログイン・認証系の画面の枠（PC は幅 400px、スマートフォンは全幅。設計 7.1）。 */
export function AuthCard({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <div className={wide ? 'auth-card auth-card-wide' : 'auth-card'}>{children}</div>;
}
