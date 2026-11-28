import { Button, Group, Text } from '@mantine/core';
import { AppModal } from '../../components/AppModal';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  getLastActivityAt,
  getSyncIdleExpiresAt,
  resetActivity,
  subscribeActivity,
} from '../../api/activity';
import { fetchSession } from '../../api/client';
import { setCsrfToken } from '../../api/csrf';
import { storeSession } from '../../api/session';
import { FormAlert } from '../../components/FormAlert';
import { useAlertDialogRole } from '../../hooks/useAlertDialogRole';
import { useLogout } from '../../hooks/useLogout';
import { Z_SESSION_WARNING } from '../../lib/layers';
import { messages } from '../../messages';
import type { Session } from '../../shared';

const m = messages.auth.expiry;
/** 予告は期限の5分前（設計 5.8） */
export const WARN_BEFORE_MS = 5 * 60_000;
/**
 * サーバーは最後の操作の記録を60秒に1回に間引く（API 2.1）ため、画面で覚えた操作の時刻は、
 * サーバーの記録より最大60秒遅いことがある。画面の判定はその分だけ早める（RV1-001）。
 */
export const ACTIVITY_THROTTLE_MS = 60_000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** 無操作で失効する時刻（ミリ秒）。サーバーが返した値と、直近の操作の時刻から決める。 */
export function idleDeadline(
  session: { idleExpiresAt: string; idleTimeoutSeconds: number },
  lastActivityAt: number | null,
  syncIdleExpiresAt: number | null,
): number {
  const fromSession = new Date(session.idleExpiresAt).getTime();
  const fromActivity =
    lastActivityAt === null
      ? 0
      : lastActivityAt + session.idleTimeoutSeconds * 1000 - ACTIVITY_THROTTLE_MS;
  return Math.max(fromSession, fromActivity, syncIdleExpiresAt ?? 0);
}

/**
 * ログイン期限の予告（設計 5.8、DES-112、NFR-009）。通常の状態（ok）の画面だけに置く。
 * - 無操作の期限の5分前：［続ける］［ログアウト］。［続ける］は GET /auth/session（操作に数えられる）を呼んで延長する。
 * - 絶対期限（12時間）の5分前：［閉じる］のみ（続けられない）。
 * - 期限の時刻に達したら、画面の状態を捨ててログイン画面へ移す（CSRF トークンの破棄・操作の記録の消去・
 *   キャッシュの消去のあと、案内と戻り先つきで SCR-01 へ。サーバーのセッションは自然に失効するので API は呼ばない）。
 *   別のタブの操作で期限が延びていても、`GET /sync` の `sessionIdleExpiresAt` が入るまでは検知できない（W1-5）。
 * 時刻はサーバーが返した値から決める（画面だけの時計では決めない）。
 */
export function SessionExpiryWarning({ session }: { session: Session }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const expiredRef = useRef(false);
  const logout = useLogout('loggedOut');
  const roleRef = useAlertDialogRole();
  const lastActivity = useSyncExternalStore(subscribeActivity, getLastActivityAt);
  const syncIdle = useSyncExternalStore(subscribeActivity, getSyncIdleExpiresAt);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [absoluteDismissed, setAbsoluteDismissed] = useState(false);

  const idleAt = idleDeadline(session, lastActivity, syncIdle);
  const absoluteAt = new Date(session.absoluteExpiresAt).getTime();

  // 次に表示が変わる時刻まで待つ
  useEffect(() => {
    const current = Date.now();
    const boundaries = [idleAt - WARN_BEFORE_MS, idleAt, absoluteAt - WARN_BEFORE_MS, absoluteAt]
      // 表示に使っている時刻（now）より後の境目。描画が遅れて now が古いままでも、過ぎた境目をすぐ拾う
      .filter((t) => t > now)
      .sort((a, b) => a - b);
    const next = boundaries[0];
    if (next === undefined) return undefined;
    const id = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(next - current, 0) + 20, MAX_TIMEOUT_MS),
    );
    return () => window.clearTimeout(id);
  }, [idleAt, absoluteAt, now]);

  // 期限に達した：画面の状態を捨ててログイン画面へ（RV1-001）
  const expiredReason = now >= absoluteAt ? 'expired' : now >= idleAt ? 'idle' : null;
  useEffect(() => {
    if (expiredReason === null || expiredRef.current) return;
    expiredRef.current = true;
    setCsrfToken(null);
    resetActivity();
    queryClient.clear();
    const returnTo = `${location.pathname}${location.search}`;
    const search = returnTo === '/' ? '' : `?returnTo=${encodeURIComponent(returnTo)}`;
    void navigate(`/login${search}`, { replace: true, state: { notice: expiredReason } });
  }, [expiredReason, queryClient, navigate, location.pathname, location.search]);

  const absoluteWarning = now >= absoluteAt - WARN_BEFORE_MS && now < absoluteAt;
  const idleWarning = now >= idleAt - WARN_BEFORE_MS && now < idleAt;

  const keep = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const next = await fetchSession();
      storeSession(queryClient, next);
      setNow(Date.now());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (absoluteWarning && !absoluteDismissed) {
    return (
      <AppModal
        opened
        onClose={() => setAbsoluteDismissed(true)}
        title={m.absoluteTitle}
        closeOnClickOutside={false}
        withCloseButton={false}
        centered
        // 再認証を含むどのダイアログより前（設計 5.12.1。BUG-009）
        zIndex={Z_SESSION_WARNING}
      >
        <div ref={roleRef}>
          <Text>{m.absoluteBody}</Text>
          <Group justify="flex-end" mt="lg">
            <Button data-autofocus onClick={() => setAbsoluteDismissed(true)}>
              {m.close}
            </Button>
          </Group>
        </div>
      </AppModal>
    );
  }

  if (idleWarning) {
    return (
      <AppModal
        opened
        onClose={() => undefined}
        title={m.idleTitle}
        closeOnClickOutside={false}
        closeOnEscape={false}
        withCloseButton={false}
        centered
        // 再認証を含むどのダイアログより前（設計 5.12.1。BUG-009）
        zIndex={Z_SESSION_WARNING}
      >
        <div ref={roleRef}>
          {failed ? <FormAlert tone="error">{m.keepFailed}</FormAlert> : null}
          <Text>{m.idleBody}</Text>
          <Group justify="flex-end" mt="lg" gap="sm">
            <Button variant="default" onClick={() => logout.mutate()}>
              {m.logout}
            </Button>
            <Button
              data-autofocus
              loading={busy}
              loaderProps={{ size: 'xs' }}
              onClick={() => void keep()}
            >
              {busy ? m.keeping : m.keep}
            </Button>
          </Group>
        </div>
      </AppModal>
    );
  }

  return null;
}
