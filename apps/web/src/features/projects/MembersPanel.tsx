import { Button, Group, Select, Table, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { apiFetch, apiPath } from '../../api/client';
import { isApiError } from '../../api/problem';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { FormAlert } from '../../components/FormAlert';
import { LoadErrorCard, LoadingRows } from '../../components/LoadErrorCard';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { messages } from '../../messages';
import type { DirectoryItem, ProjectMember } from '../../shared';
import { projectKey } from './ProjectInfoForm';

const m = messages.projects.detail.members;

export const membersKey = (projectId: string) => ['project', projectId, 'members'] as const;

export const membersQuery = (projectId: string) => ({
  queryKey: membersKey(projectId),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch<{ items: ProjectMember[] }>(apiPath`/projects/${projectId}/members`, { signal }),
});
export const DIRECTORY_KEY = ['users', 'directory'] as const;

function roleLabel(role: string | undefined): string {
  if (role === 'admin' || role === 'member' || role === 'viewer') return messages.users.role[role];
  return role ?? '';
}

/**
 * SCR-11 のメンバー。管理者だけが追加・外す。アーカイブ中は出したまま無効にして理由を添える（設計 6.1）。
 * 担当者・閲覧者は読み取りだけ（編集部品を出さない）。
 */
export function MembersPanel({
  projectId,
  isAdmin,
  editable,
  archived,
}: {
  projectId: string;
  isAdmin: boolean;
  /** 管理者で、PC で、アーカイブ中でない */
  editable: boolean;
  archived: boolean;
}) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<ErrorText | null>(null);
  const [removing, setRemoving] = useState<ProjectMember | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const members = useQuery(membersQuery(projectId));
  const directory = useQuery({
    queryKey: DIRECTORY_KEY,
    queryFn: ({ signal }) => apiFetch<{ items: DirectoryItem[] }>('/users/directory', { signal }),
    enabled: isAdmin,
  });

  const items = members.data?.items ?? [];
  const memberIds = new Set(items.map((x) => x.user.id));
  const candidates = (directory.data?.items ?? []).filter(
    (u) => u.isActive && !memberIds.has(u.id),
  );

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: membersKey(projectId) });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  const onError = (e: unknown) => {
    if (isApiError(e) && e.code === 'PROJECT_ARCHIVED') {
      setError({ message: messages.common.archived.body });
      void queryClient.invalidateQueries({ queryKey: projectKey(projectId) });
    } else if (
      isApiError(e) &&
      (e.code === 'INVALID_REFERENCE' ||
        e.code === 'USER_INACTIVE' ||
        e.errors.some((x) => x.code === 'USER_INACTIVE' || x.code === 'INVALID_REFERENCE'))
    ) {
      setError({ message: m.inactive });
      void queryClient.invalidateQueries({ queryKey: DIRECTORY_KEY });
    } else setError(describeApiError(e));
  };

  const add = async () => {
    if (!selected || adding) return;
    setAdding(true);
    setError(null);
    try {
      await apiFetch(apiPath`/projects/${projectId}/members`, {
        method: 'POST',
        body: { userId: selected },
      });
      setSelected(null);
      refreshAll();
      notifications.show({ message: m.added, color: 'green' });
    } catch (e) {
      onError(e);
    } finally {
      setAdding(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    setError(null);
    try {
      await apiFetch(apiPath`/projects/${projectId}/members/${removing.user.id}`, {
        method: 'DELETE',
      });
    } catch (e) {
      // メンバーでなければ 404。画面は成功として扱ってよい（API 4.3 #27）
      if (!(isApiError(e) && e.status === 404)) {
        setRemoveBusy(false);
        setRemoving(null);
        onError(e);
        return;
      }
    }
    setRemoveBusy(false);
    setRemoving(null);
    refreshAll();
    notifications.show({ message: m.removed, color: 'green' });
  };

  return (
    <div>
      <FormAlert tone="error" error={error} />
      {isAdmin && !editable ? (
        <Text size="sm" mb="sm">
          {archived ? m.archivedReason : null}
        </Text>
      ) : null}
      {editable ? (
        <Group align="flex-end" gap="sm" mb="md">
          <Select
            label={m.addLabel}
            placeholder={m.addPlaceholder}
            searchable
            clearable
            nothingFoundMessage={m.none}
            data={candidates.map((u) => ({ value: u.id, label: u.displayName }))}
            value={selected}
            onChange={setSelected}
          />
          <Button onClick={() => void add()} loading={adding} loaderProps={{ size: 'xs' }}>
            {adding ? m.adding : m.add}
          </Button>
        </Group>
      ) : null}

      {members.isPending ? (
        <LoadingRows label={messages.loading} rows={3} />
      ) : members.isError && !members.data ? (
        <LoadErrorCard
          message={messages.common.loadFailed(messages.projects.detail.sections.members)}
          error={members.error}
          onRetry={() => void members.refetch()}
        />
      ) : items.length === 0 ? (
        <Text>{m.empty}</Text>
      ) : (
        <Table withTableBorder striped>
          <Table.Caption className="visually-hidden">{m.tableLabel}</Table.Caption>
          <Table.Thead>
            <Table.Tr>
              <Table.Th scope="col">{m.col.name}</Table.Th>
              {isAdmin ? <Table.Th scope="col">{m.col.role}</Table.Th> : null}
              {editable ? <Table.Th scope="col">{m.col.actions}</Table.Th> : null}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {items.map((x) => (
              <Table.Tr key={x.user.id}>
                <Table.Th scope="row" fw={400}>
                  {x.user.displayName}
                  {x.user.isActive ? '' : m.inactiveMark}
                </Table.Th>
                {isAdmin ? <Table.Td>{roleLabel(x.role)}</Table.Td> : null}
                {editable ? (
                  <Table.Td>
                    <Button
                      size="compact-sm"
                      variant="default"
                      aria-label={m.removeLabel(x.user.displayName)}
                      onClick={() => setRemoving(x)}
                    >
                      {m.remove}
                    </Button>
                  </Table.Td>
                ) : null}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}

      <ConfirmDialog
        opened={removing !== null}
        title={m.confirmTitle(removing?.user.displayName ?? '')}
        runLabel={m.confirmRun}
        busyLabel={m.confirmBusy}
        busy={removeBusy}
        danger
        onRun={() => void remove()}
        onCancel={() => setRemoving(null)}
      >
        <Text>{m.confirmBody(removing?.user.displayName ?? '')}</Text>
      </ConfirmDialog>
    </div>
  );
}
