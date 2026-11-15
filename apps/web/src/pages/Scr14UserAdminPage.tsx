import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  Menu,
  Skeleton,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { apiFetch, apiPath } from '../api/client';
import { isApiError } from '../api/problem';
import { useSession } from '../api/session';
import { FormAlert } from '../components/FormAlert';
import { PageHeading } from '../components/PageHeading';
import { ActionConfirm, type ConfirmKind } from '../features/users/ActionConfirm';
import { ResultDialog } from '../features/users/ResultDialog';
import { UserFormDialog, type UserFormMode } from '../features/users/UserFormDialog';
import { mfaCell, passwordCell, roleLabel, statusLabel } from '../features/users/userFormat';
import { isReauthCancelled, useReauth } from '../features/auth/ReauthDialog';
import { describeApiError } from '../lib/apiMessage';
import { messages } from '../messages';
import type { User, UserWithEnrollmentCode } from '../shared';

const m = messages.users;

const USERS_KEY = ['users'] as const;

type Dialog =
  | { kind: 'form'; mode: UserFormMode; user?: User }
  | { kind: 'confirm'; action: ConfirmKind; user: User }
  | null;

interface Result {
  user: UserWithEnrollmentCode;
  password?: string | undefined;
}

function CellValue({ text, warn }: { text: string; warn?: boolean | undefined }) {
  return warn ? (
    <span className="cell-warn">
      <span aria-hidden="true">⚠ </span>
      <span className="visually-hidden">{m.warn}：</span>
      {text}
    </span>
  ) : (
    <>{text}</>
  );
}

function RowMenu({
  user,
  isSelf,
  onEdit,
  onToggleActive,
  onReset,
  onResetMfa,
  onAnonymize,
}: {
  user: User;
  isSelf: boolean;
  onEdit: () => void;
  onToggleActive: () => void;
  onReset: () => void;
  onResetMfa: () => void;
  onAnonymize: () => void;
}) {
  const anonymized = user.anonymizedAt !== null;
  const item = (label: string, onClick: () => void, reason: string | null) => (
    <Menu.Item onClick={onClick} disabled={reason !== null}>
      {label}
      {reason ? (
        <Text size="xs" component="span" display="block">
          {reason}
        </Text>
      ) : null}
    </Menu.Item>
  );

  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={m.menu(user.displayName)}>
          <span aria-hidden="true">⋮</span>
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {item(m.actions.edit, onEdit, anonymized ? m.reason.anonymized : null)}
        {user.isActive
          ? item(m.actions.deactivate, onToggleActive, isSelf ? m.reason.self : null)
          : item(m.actions.activate, onToggleActive, anonymized ? m.reason.anonymized : null)}
        {item(
          m.actions.resetPassword,
          onReset,
          anonymized ? m.reason.anonymized : isSelf ? m.reason.self : null,
        )}
        {item(
          m.actions.resetMfa,
          onResetMfa,
          user.role !== 'admin'
            ? m.reason.adminOnly
            : isSelf
              ? m.reason.selfMfa
              : anonymized
                ? m.reason.anonymized
                : null,
        )}
        {item(
          m.actions.anonymize,
          onAnonymize,
          anonymized ? m.reason.anonymized : user.isActive ? m.reason.notInactive : null,
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/** SCR-14 ユーザー管理（DES-005・DES-030）。管理者・PC のみ（入口は AdminGate）。 */
export function UserAdminPage() {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const selfId = session?.user.id ?? '';
  const reauth = useReauth();

  const [includeInactive, setIncludeInactive] = useState(false);
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [actionError, setActionError] = useState<ReturnType<typeof describeApiError> | null>(null);

  const query = useQuery({
    queryKey: USERS_KEY,
    queryFn: ({ signal }) => apiFetch<{ items: User[] }>('/users', { signal }),
  });
  const users = query.data?.items;

  const visible = useMemo(() => {
    const needle = search.normalize('NFKC').trim().toLowerCase();
    return (users ?? []).filter((u) => {
      if (!includeInactive && !u.isActive) return false;
      if (!needle) return true;
      return (
        u.loginId.toLowerCase().includes(needle) || u.displayName.toLowerCase().includes(needle)
      );
    });
  }, [users, includeInactive, search]);

  const activeAdmins = (users ?? []).filter((u) => u.role === 'admin' && u.isActive).length;

  const refresh = () => void queryClient.invalidateQueries({ queryKey: USERS_KEY });

  // 他の管理者が先に更新した（409）：最新を読み込み、やり直してもらう（設計 5.4 の簡易版）
  const onConflict = () => {
    setDialog(null);
    refresh();
    notifications.show({ message: m.dialog.conflict, color: 'red' });
  };

  const showResult = (user: UserWithEnrollmentCode, password?: string) => {
    setDialog(null);
    refresh();
    setResult({ user, password });
  };

  const toggleActive = (user: User) => {
    if (user.isActive) {
      setDialog({ kind: 'confirm', action: 'deactivate', user });
      return;
    }
    // 再有効化は取り消せる操作のため、確認なしで実行する
    setActionError(null);
    // 対象が管理者のときは、サーバーが再認証を求める（SEC-056）
    reauth
      .run(() =>
        apiFetch<User>(apiPath`/users/${user.id}/activate`, {
          method: 'POST',
          body: { version: user.version },
        }),
      )
      .then(() => {
        refresh();
        notifications.show({ message: m.result.activated, color: 'green' });
      })
      .catch((e: unknown) => {
        if (isReauthCancelled(e)) return; // やめた：何も変わらない
        if (isApiError(e) && e.code === 'VERSION_CONFLICT') onConflict();
        else if (isApiError(e) && e.code === 'ACCOUNT_LOCKED') {
          setActionError({ message: messages.auth.reauth.locked });
        } else if (isApiError(e) && e.code === 'USER_ANONYMIZED') {
          setActionError({ message: m.dialog.anonymizedTarget });
        } else setActionError(describeApiError(e));
      });
  };

  return (
    <section data-scr="SCR-14">
      <Group justify="space-between" align="flex-start" mb="md">
        <PageHeading title={m.title} />
        <Button onClick={() => setDialog({ kind: 'form', mode: 'create' })}>{m.create}</Button>
      </Group>

      <FormAlert tone="error" error={actionError} />

      <Group gap="lg" align="flex-end" mb="md">
        <Checkbox
          label={m.includeInactive}
          checked={includeInactive}
          onChange={(e) => setIncludeInactive(e.currentTarget.checked)}
        />
        <TextInput
          label={m.search}
          placeholder={m.searchHint}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
          autoComplete="off"
        />
      </Group>

      {query.isPending ? (
        <div role="status" aria-busy="true" aria-label={m.loading}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={36} mb="xs" />
          ))}
        </div>
      ) : query.isError && !users ? (
        <div className="error-card" role="alert">
          <Text>{m.loadFailed}</Text>
          {isApiError(query.error) && query.error.requestId ? (
            <Text size="sm">
              {messages.error.requestId}：
              <code className="request-id">{query.error.requestId}</code>
            </Text>
          ) : null}
          <Button mt="sm" variant="default" onClick={() => void query.refetch()}>
            {m.reload}
          </Button>
        </div>
      ) : (
        <>
          <Table.ScrollContainer minWidth={900}>
            <Table className="user-table" striped withTableBorder>
              <Table.Caption className="visually-hidden">{m.tableLabel}</Table.Caption>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th scope="col">{m.col.loginId}</Table.Th>
                  <Table.Th scope="col">{m.col.displayName}</Table.Th>
                  <Table.Th scope="col">{m.col.role}</Table.Th>
                  <Table.Th scope="col">{m.col.status}</Table.Th>
                  <Table.Th scope="col">{m.col.password}</Table.Th>
                  <Table.Th scope="col">{m.col.mfa}</Table.Th>
                  <Table.Th scope="col">{m.col.actions}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {visible.map((u) => {
                  const pw = passwordCell(u);
                  const mfa = mfaCell(u);
                  return (
                    <Table.Tr key={u.id}>
                      <Table.Th scope="row" fw={400}>
                        {u.loginId}
                      </Table.Th>
                      <Table.Td>{u.displayName}</Table.Td>
                      <Table.Td>{roleLabel(u.role)}</Table.Td>
                      <Table.Td>{statusLabel(u)}</Table.Td>
                      <Table.Td>
                        <CellValue {...pw} />
                      </Table.Td>
                      <Table.Td>
                        <CellValue {...mfa} />
                      </Table.Td>
                      <Table.Td>
                        <RowMenu
                          user={u}
                          isSelf={u.id === selfId}
                          onEdit={() => setDialog({ kind: 'form', mode: 'edit', user: u })}
                          onToggleActive={() => toggleActive(u)}
                          onReset={() => setDialog({ kind: 'form', mode: 'reset', user: u })}
                          onResetMfa={() =>
                            setDialog({ kind: 'confirm', action: 'resetMfa', user: u })
                          }
                          onAnonymize={() =>
                            setDialog({ kind: 'confirm', action: 'anonymize', user: u })
                          }
                        />
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {visible.length === 0 ? <Text mt="md">{m.noMatch}</Text> : null}
        </>
      )}

      {dialog?.kind === 'form' ? (
        <UserFormDialog
          key={`${dialog.mode}-${dialog.user?.id ?? 'new'}`}
          mode={dialog.mode}
          user={dialog.user}
          selfId={selfId}
          runWithReauth={reauth.run}
          onClose={() => setDialog(null)}
          onDone={(r) => {
            if (r.password !== undefined || r.user.enrollmentCode) showResult(r.user, r.password);
            else {
              setDialog(null);
              refresh();
              notifications.show({ message: m.result.updated, color: 'green' });
            }
          }}
          onConflict={onConflict}
        />
      ) : null}
      {dialog?.kind === 'confirm' ? (
        <ActionConfirm
          key={`${dialog.action}-${dialog.user.id}`}
          kind={dialog.action}
          user={dialog.user}
          lastAdminWarning={
            dialog.action === 'deactivate' && dialog.user.role === 'admin' && activeAdmins - 1 <= 1
          }
          runWithReauth={reauth.run}
          onClose={() => setDialog(null)}
          onDone={(action, r) => {
            if (action === 'resetMfa' && r.enrollmentCode) showResult(r);
            else {
              setDialog(null);
              refresh();
              notifications.show({
                message: action === 'deactivate' ? m.result.deactivated : m.result.anonymized,
                color: 'green',
              });
            }
          }}
          onConflict={onConflict}
        />
      ) : null}
      {result ? (
        <ResultDialog
          user={result.user}
          password={result.password}
          onClose={() => setResult(null)}
        />
      ) : null}
      {reauth.dialog}
    </section>
  );
}
