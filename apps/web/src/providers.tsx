import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { onUnauthenticated } from './api/client';
import { SESSION_QUERY_KEY } from './api/session';
import { Z_FLOATING } from './lib/layers';
import { theme } from './theme';

/**
 * テーマ・通知・TanStack Query をまとめる。
 * 操作中に 401 UNAUTHENTICATED を受けたら、セッションを取り直させる
 * （SessionLayout が 401 を見て SCR-01 へ移し、開いていた URL を戻り先に持たせる）。
 */
export function AppProviders({
  client,
  children,
  testEnv = false,
}: {
  client: QueryClient;
  children: ReactNode;
  /** 試験用：Mantine の動き（遷移）を止める */
  testEnv?: boolean;
}) {
  useEffect(() => {
    onUnauthenticated(() => {
      void client.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
    });
    return () => onUnauthenticated(null);
  }, [client]);

  return (
    <MantineProvider
      theme={theme}
      defaultColorScheme="light"
      // CSP（style-src 'self'）のため、実行時の <style> の差し込みをやめ、同じ内容を
      // generated/mantine-theme.css（main.tsx で読む。mantineStaticCss.test.tsx が一致を確認）にする。
      withCssVariables={false}
      withGlobalClasses={false}
      {...(testEnv ? { env: 'test' as const } : {})}
    >
      <Notifications position="bottom-right" autoClose={4000} zIndex={Z_FLOATING} />
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </MantineProvider>
  );
}
