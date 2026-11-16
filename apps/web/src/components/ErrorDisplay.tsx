import { Anchor, Button, Group, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { isApiError } from '../api/problem';
import { MAINTENANCE_RECONNECT_MS } from '../config';
import { currentMaintenanceEnd, formatMaintenanceEnd } from '../lib/noticeTime';
import { messages } from '../messages';
import { ACTIVE_NOTICES_KEY } from './NoticeBanner';
import { PageHeading } from './PageHeading';
import type { ActiveNotice } from '../shared';

/** SCR-E の種類（詳細設計 画面 7.17） */
export type ErrorKind =
  'forbidden' | 'notFound' | 'server' | 'maintenance' | 'network' | 'pcOnly' | 'unsupported';

export function errorKindFromError(error: unknown): ErrorKind {
  if (isApiError(error)) {
    if (error.isNetworkError) return 'network';
    if (error.status === 403) return 'forbidden';
    if (error.status === 404) return 'notFound';
    if (error.status === 503) return 'maintenance';
  }
  return 'server';
}

export interface ErrorDisplayProps {
  kind: ErrorKind;
  /** 500 のときだけ利用者に示す（ログと照合するための ID） */
  requestId?: string | undefined;
  /** 保守中：再接続の処理。指定すると 60 秒ごとに自動で呼ぶ。 */
  onReconnect?: (() => void) | undefined;
}

function CopyRequestId({ requestId }: { requestId: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(requestId).then(() => setCopied(true));
  };
  return (
    <Group gap="sm" align="center">
      <Text component="span">
        {messages.error.requestId}：<code className="request-id">{requestId}</code>
      </Text>
      <Button size="compact-sm" variant="default" onClick={copy}>
        {messages.error.copy}
      </Button>
      <span role="status" aria-live="polite">
        {copied ? messages.error.copied : ''}
      </span>
    </Group>
  );
}

/**
 * 保守中の本文。停止予定（お知らせ）の範囲に今が入っているときだけ、終了予定の時刻を示す（設計 7.17）。
 * お知らせは帯が取得したキャッシュを読むだけで、ここからは取りに行かない（保守中は API が応答しないため）。
 */
function MaintenanceBody() {
  const { data } = useQuery<{ items: ActiveNotice[] }>({
    queryKey: ACTIVE_NOTICES_KEY,
    enabled: false,
  });
  const end = currentMaintenanceEnd(data?.items ?? []);
  return (
    <>
      {end
        ? messages.error.maintenance.bodyWithEnd(formatMaintenanceEnd(end))
        : messages.error.maintenance.body}
    </>
  );
}

/**
 * SCR-E 共通：エラー表示。権限なし・見つからない・保守中・想定外・通信失敗・PC 専用の案内を出す。
 * 利用者には内部の情報を出さない（NFR-013）。文言はすべて React のテキストとして描画する。
 */
export function ErrorDisplay({ kind, requestId, onReconnect }: ErrorDisplayProps) {
  const navigate = useNavigate();
  const text = messages.error[kind];

  useEffect(() => {
    if (kind !== 'maintenance' || !onReconnect) return undefined;
    const id = window.setInterval(onReconnect, MAINTENANCE_RECONNECT_MS);
    return () => window.clearInterval(id);
  }, [kind, onReconnect]);

  return (
    <section className="error-display" data-kind={kind}>
      <PageHeading title={text.title} />
      <p>{kind === 'maintenance' ? <MaintenanceBody /> : text.body}</p>

      {kind === 'server' && requestId ? <CopyRequestId requestId={requestId} /> : null}
      {kind === 'maintenance' ? <p>{messages.error.reconnectAuto}</p> : null}

      <Group mt="md" gap="sm">
        {kind === 'maintenance' && onReconnect ? (
          <Button onClick={onReconnect}>{messages.error.reconnect}</Button>
        ) : null}
        {kind === 'server' || kind === 'network' ? (
          <Button variant="default" onClick={() => window.location.reload()}>
            {messages.error.reload}
          </Button>
        ) : null}
        {kind !== 'unsupported' && kind !== 'maintenance' ? (
          <Button component={Link} to="/" variant={kind === 'server' ? 'default' : 'filled'}>
            {messages.error.toDashboard}
          </Button>
        ) : null}
        {kind === 'notFound' ? (
          <Anchor component="button" type="button" onClick={() => void navigate(-1)}>
            {messages.error.back}
          </Anchor>
        ) : null}
      </Group>
    </section>
  );
}
