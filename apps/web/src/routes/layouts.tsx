import { Alert, Button, Center, Loader } from '@mantine/core';
import { Navigate, Outlet, useLocation } from 'react-router';
import { getLastActivityAt, getSyncIdleExpiresAt } from '../api/activity';
import { getForcedLoginNotice } from '../api/loginNotice';
import { isApiError } from '../api/problem';
import { useSession, type LoginNotice } from '../api/session';
import { AppShell } from '../components/AppShell';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { NoticeBanner } from '../components/NoticeBanner';
import { SiteFooter } from '../components/SiteFooter';
import { ErrorDisplay, errorKindFromError } from '../components/ErrorDisplay';
import { SessionExpiryWarning, idleDeadline } from '../features/auth/SessionExpiryWarning';
import { useIsPhone } from '../hooks/useIsPhone';
import { safeReturnTo } from '../lib/returnTo';
import { messages } from '../messages';
import type { Session, SessionState } from '../shared';

/** 制限状態ごとの遷移先（設計 4.2） */
export const STATE_PATH: Record<SessionState, string> = {
  ok: '/',
  mfa_verification_required: '/login/mfa',
  password_change_required: '/password',
  mfa_enrollment_required: '/mfa/enroll',
};

/**
 * 失効して戻すときの案内（設計 4.2）。以前にログインしていた形跡（取得済みのセッション）があるときだけ出す。
 * 制限状態のまま15分たった → 時間切れ／無操作の期限を過ぎていた → 無操作／それ以外 → 有効期限切れ。
 */
function loginNoticeFor(previous: Session | undefined): LoginNotice | undefined {
  if (!previous) return undefined;
  if (previous.state !== 'ok') return 'timeout';
  const deadline = idleDeadline(previous, getLastActivityAt(), getSyncIdleExpiresAt());
  return Date.now() >= deadline ? 'idle' : 'expired';
}

function Loading() {
  return (
    <Center mih="50vh" role="status" aria-label={messages.loading}>
      <Loader />
    </Center>
  );
}

/**
 * ログイン後の画面の入口。セッションを確認し、
 * 未ログイン（401）→ SCR-01（戻り先つき）、制限状態 → 該当画面、503・通信失敗 → SCR-E を出す。
 * `allow` に含まれない状態のときは、その状態の画面へ移す。
 */
export function SessionLayout({ allow }: { allow: readonly SessionState[] }) {
  const location = useLocation();
  const { data: session, error, isPending, refetch } = useSession();

  if (isPending) return <Loading />;

  // 確定した未ログイン（401）だけは、読み込み済みでもログイン画面へ移す（戻り先つき）
  if (isApiError(error) && error.status === 401) {
    const returnTo = `${location.pathname}${location.search}`;
    const search = returnTo === '/' ? '' : `?returnTo=${encodeURIComponent(returnTo)}`;
    return (
      <Navigate
        to={`/login${search}`}
        replace
        state={
          { notice: getForcedLoginNotice() ?? loginNoticeFor(session) } satisfies {
            notice?: LoginNotice | undefined;
          }
        }
      />
    );
  }

  // まだ一度も読めていない場合だけ、SCR-E に切り替える。
  // 読み込み済みなら、取り直しの失敗（通信断・5xx）で画面を消さない（REQ-055：入力中の値を残す）
  if (!session) {
    // 保守中のお知らせ（停止予定）を読めるよう、帯はエラーの画面にも出す（設計 5.2）
    return (
      <>
        <NoticeBanner />
        <ErrorDisplay
          kind={errorKindFromError(error)}
          requestId={isApiError(error) ? error.requestId : undefined}
          onReconnect={() => void refetch()}
        />
        <SiteFooter center />
      </>
    );
  }

  if (!allow.includes(session.state)) {
    // 通常の状態に変わったとき（第二要素の確認の直後など）は、戻り先（検証済み）があればそこへ
    const target =
      session.state === 'ok'
        ? safeReturnTo(new URLSearchParams(location.search).get('returnTo'))
        : STATE_PATH[session.state];
    return <Navigate to={target} replace />;
  }

  return (
    <AppShell session={session} minimal={session.state !== 'ok'}>
      {error ? (
        <Alert color="yellow" role="status" mb="md" title={messages.session.refreshFailed}>
          <Button size="compact-sm" variant="default" onClick={() => void refetch()}>
            {messages.session.retry}
          </Button>
        </Alert>
      ) : null}
      <ErrorBoundary resetKey={location.pathname}>
        <Outlet />
      </ErrorBoundary>
      {session.state === 'ok' ? <SessionExpiryWarning session={session} /> : null}
    </AppShell>
  );
}

/** ログイン前の画面（SCR-01）。ナビゲーションなし。 */
export function PublicLayout() {
  const location = useLocation();
  return (
    <>
      <NoticeBanner />
      <header className="app-header">
        <span className="app-brand">{messages.appName}</span>
      </header>
      <main id="main" className="app-main app-main-flush">
        <ErrorBoundary resetKey={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
      <SiteFooter center />
    </>
  );
}

/**
 * 管理者専用の画面（SCR-13〜16）。
 * 管理者以外は SCR-E「権限なし」、スマートフォンの管理者は SCR-E「PC で操作してください」。
 */
export function AdminGate({ allowPhone = false }: { allowPhone?: boolean }) {
  const { data: session } = useSession();
  const phone = useIsPhone();
  if (session?.user.role !== 'admin') return <ErrorDisplay kind="forbidden" />;
  if (phone && !allowPhone) return <ErrorDisplay kind="pcOnly" />;
  return <Outlet />;
}
