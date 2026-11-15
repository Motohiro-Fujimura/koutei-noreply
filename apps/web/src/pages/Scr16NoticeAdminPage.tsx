import { Button, Group, Table, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { apiFetch, apiPath } from '../api/client';
import { isApiError, type ApiError } from '../api/problem';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ConflictDialog } from '../components/ConflictDialog';
import { FormAlert } from '../components/FormAlert';
import { LoadErrorCard, LoadingRows } from '../components/LoadErrorCard';
import { ACTIVE_NOTICES_KEY } from '../components/NoticeBanner';
import { PageHeading } from '../components/PageHeading';
import { NoticeFormDialog } from '../features/notices/NoticeFormDialog';
import { describeApiError, type ErrorText } from '../lib/apiMessage';
import { formatMaintenanceRange, formatMonthDay, noticeStatus } from '../lib/noticeTime';
import { messages } from '../messages';
import type { Notice } from '../shared';

const m = messages.notices;

const PAGE = 50;
const NOTICES_KEY = ['notices', 'admin'] as const;

const HEAD_LENGTH = 40;
function head(body: string): { shown: string; rest: string } {
  const chars = [...body.replace(/\s+/g, ' ')];
  return {
    shown: chars.slice(0, HEAD_LENGTH).join(''),
    rest: chars.slice(HEAD_LENGTH).join(''),
  };
}

type Dialog =
  | { kind: 'form'; id: string | null }
  | { kind: 'end'; id: string }
  | { kind: 'cancel'; id: string }
  | null;

/** SCR-16 お知らせ管理（DES-027）。管理者のみ・PC のみ（入口は AdminGate）。 */
export function NoticeAdminPage() {
  const queryClient = useQueryClient();
  const [limit, setLimit] = useState(PAGE);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [conflict, setConflict] = useState<{ error: ApiError; operation: string } | null>(null);
  const [error, setError] = useState<ErrorText | null>(null);
  const [busy, setBusy] = useState(false);

  const query = useQuery({
    queryKey: [...NOTICES_KEY, limit],
    queryFn: ({ signal }) =>
      apiFetch<{ items: Notice[]; total: number; limit: number; offset: number }>('/notices', {
        query: { limit, offset: 0 },
        signal,
      }),
    placeholderData: (prev) => prev,
  });
  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const target = (id: string) => items.find((n) => n.id === id);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: NOTICES_KEY });
    void queryClient.invalidateQueries({ queryKey: ACTIVE_NOTICES_KEY });
  };

  const endTarget =
    dialog?.kind === 'end' || dialog?.kind === 'cancel' ? target(dialog.id) : undefined;

  // 表示の終了（表示中）・予約の取り消し（表示前）：サーバーの時刻で終える（API 4.7 #56 の endNow。SEC-071）。
  // 端末の時計は使わない。表示前のお知らせは、サーバーが表示開始も現在にそろえる
  const endNotice = async () => {
    if (!endTarget || !dialog) return;
    const cancelling = dialog.kind === 'cancel';
    setBusy(true);
    setError(null);
    try {
      await apiFetch(apiPath`/notices/${endTarget.id}`, {
        method: 'PATCH',
        body: { version: endTarget.version, endNow: true },
      });
      setDialog(null);
      refresh();
      notifications.show({ message: cancelling ? m.cancelled : m.ended, color: 'green' });
    } catch (e) {
      setDialog(null);
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
        setConflict({ error: e, operation: cancelling ? m.cancelTitle : m.endTitle });
      } else if (
        isApiError(e) &&
        e.status === 400 &&
        e.errors.some((x) => x.code === 'DATETIME_ORDER')
      ) {
        setError({ message: m.error.datetimeOrder });
      } else setError(describeApiError(e));
    } finally {
      setBusy(false);
    }
  };

  /** 編集ダイアログの競合の［閉じる］：一覧を取り直し、この行の最新を返す */
  const refetchOne = async (id: string): Promise<Notice | undefined> => {
    const res = await query.refetch();
    refresh();
    return res.data?.items.find((n) => n.id === id);
  };

  const formTarget = dialog?.kind === 'form' && dialog.id ? target(dialog.id) : undefined;
  // 状態（予約・表示中・終了）の判定に使う時刻は、一覧を取得した時刻（描画のたびには変えない）
  const now = query.dataUpdatedAt;

  return (
    <section data-scr="SCR-16">
      <Group justify="space-between" align="flex-start" mb="md">
        <PageHeading title={m.title} />
        <Button onClick={() => setDialog({ kind: 'form', id: null })}>{m.create}</Button>
      </Group>

      <FormAlert tone="error" error={error} />

      {query.isPending ? (
        <LoadingRows label={m.loading} />
      ) : query.isError && !query.data ? (
        <LoadErrorCard
          message={m.loadFailed}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : items.length === 0 ? (
        <div>
          <Text>{m.empty}</Text>
          <Button mt="sm" onClick={() => setDialog({ kind: 'form', id: null })}>
            {m.create}
          </Button>
        </div>
      ) : (
        <>
          <Table.ScrollContainer minWidth={900}>
            <Table striped withTableBorder>
              <Table.Caption className="visually-hidden">{m.tableLabel}</Table.Caption>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th scope="col">{m.col.body}</Table.Th>
                  <Table.Th scope="col">{m.col.period}</Table.Th>
                  <Table.Th scope="col">{m.col.maintenance}</Table.Th>
                  <Table.Th scope="col">{m.col.status}</Table.Th>
                  <Table.Th scope="col">{m.col.actions}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {items.map((n) => {
                  const h = head(n.body);
                  const status = noticeStatus(n, now);
                  return (
                    <Table.Tr key={n.id}>
                      <Table.Th scope="row" fw={400}>
                        <bdi>
                          {h.shown}
                          {h.rest ? (
                            <>
                              <span aria-hidden="true">…</span>
                              <span className="visually-hidden">{h.rest}</span>
                            </>
                          ) : null}
                        </bdi>
                      </Table.Th>
                      <Table.Td>
                        {formatMonthDay(n.displayFrom)}〜{formatMonthDay(n.displayUntil)}
                      </Table.Td>
                      <Table.Td>
                        {n.maintenanceStart && n.maintenanceEnd
                          ? formatMaintenanceRange(n.maintenanceStart, n.maintenanceEnd)
                          : m.none}
                      </Table.Td>
                      <Table.Td>{m.status[status]}</Table.Td>
                      <Table.Td>
                        <Group gap="xs" wrap="nowrap">
                          <Button
                            size="compact-sm"
                            variant="default"
                            aria-label={m.editLabel(h.shown)}
                            onClick={() => setDialog({ kind: 'form', id: n.id })}
                          >
                            {m.edit}
                          </Button>
                          {status === 'active' ? (
                            <Button
                              size="compact-sm"
                              variant="default"
                              aria-label={m.endLabel(h.shown)}
                              onClick={() => setDialog({ kind: 'end', id: n.id })}
                            >
                              {m.end}
                            </Button>
                          ) : null}
                          {status === 'scheduled' ? (
                            <Button
                              size="compact-sm"
                              variant="default"
                              aria-label={m.cancelLabel(h.shown)}
                              onClick={() => setDialog({ kind: 'cancel', id: n.id })}
                            >
                              {m.cancelReservation}
                            </Button>
                          ) : null}
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          <Group mt="sm" gap="md" align="center">
            <Text size="sm">{m.count(items.length, total)}</Text>
            {items.length < total ? (
              <Button variant="default" size="compact-sm" onClick={() => setLimit(limit + PAGE)}>
                {m.more}
              </Button>
            ) : null}
          </Group>
        </>
      )}

      {dialog?.kind === 'form' && (dialog.id === null || formTarget) ? (
        <NoticeFormDialog
          key={dialog.id ?? 'new'}
          notice={formTarget}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            refresh();
          }}
          onRefetch={() => refetchOne(dialog.id ?? '')}
          onReload={() => {
            setDialog(null);
            refresh();
          }}
        />
      ) : null}

      <ConfirmDialog
        opened={(dialog?.kind === 'end' || dialog?.kind === 'cancel') && endTarget !== undefined}
        title={dialog?.kind === 'cancel' ? m.cancelTitle : m.endTitle}
        runLabel={dialog?.kind === 'cancel' ? m.cancelRun : m.endRun}
        busyLabel={dialog?.kind === 'cancel' ? m.cancelBusy : m.endBusy}
        busy={busy}
        danger
        onRun={() => void endNotice()}
        onCancel={() => setDialog(null)}
      >
        <Text>{dialog?.kind === 'cancel' ? m.cancelBody : m.endBody}</Text>
      </ConfirmDialog>

      {conflict ? (
        <ConflictDialog
          conflict={conflict.error.conflict}
          what={m.conflictWhat}
          operation={conflict.operation}
          onReload={() => {
            setConflict(null);
            setDialog(null);
            refresh();
          }}
          onClose={() => {
            setConflict(null);
            refresh();
          }}
        />
      ) : null}
    </section>
  );
}
