import { Button, Group, Text, TextInput } from '@mantine/core';
import { AppModal } from '../../components/AppModal';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type DragEvent, type FormEvent } from 'react';
import { apiFetch, apiPath } from '../../api/client';
import { isApiError, type ApiError } from '../../api/problem';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ConflictDialog } from '../../components/ConflictDialog';
import { OthersChangedNote } from '../../components/OthersChangedNote';
import { FormAlert } from '../../components/FormAlert';
import { LoadErrorCard, LoadingRows } from '../../components/LoadErrorCard';
import { useDiscardClose } from '../../hooks/useDiscardGuard';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { moveItem } from '../../lib/reorder';
import { messages } from '../../messages';
import { MAX_LENGTH, type Process, type ProcessListItem } from '../../shared';
import { projectKey } from './ProjectInfoForm';

const m = messages.projects.detail.processes;

export const processesKey = (projectId: string) => ['project', projectId, 'processes'] as const;

export const processesQuery = (projectId: string) => ({
  queryKey: processesKey(projectId),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch<{ items: ProcessListItem[] }>(apiPath`/projects/${projectId}/processes`, { signal }),
});

/** 工程の追加・名前の変更のダイアログ（設計 7.11）。閉じるとき入力が変わっていれば破棄の確認（6.2）。 */
function ProcessNameDialog({
  projectId,
  process,
  onClose,
  onDone,
  onRefetch,
  onReload,
  onArchived,
}: {
  projectId: string;
  /** 名前の変更のときの対象。追加は undefined */
  process?: ProcessListItem | undefined;
  onClose: () => void;
  onDone: () => void;
  /** 最新の工程の一覧を取り直して返す（競合の［閉じる］のあと、最新の版番号を得る） */
  onRefetch: () => Promise<readonly Process[] | undefined>;
  /** 競合の［最新を読み込む］：このダイアログを閉じて、一覧を最新にする */
  onReload: () => void;
  onArchived: () => void;
}) {
  const [name, setName] = useState(process?.name ?? '');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [formError, setFormError] = useState<ErrorText | null>(null);
  // 名前の変更の競合は、このダイアログの上に競合のダイアログを出す。［閉じる］で入力を残して戻る（RV2-007）
  const [conflict, setConflict] = useState<ApiError | null>(null);
  const [version, setVersion] = useState(process?.version ?? 0);
  // 比べる基準の名前（開いたときの名前。競合の［閉じる］のあと最新にする）と、他の人も変えたときの最新の名前（RV2-016(a)）
  const [baseName, setBaseName] = useState(process?.name ?? '');
  const [othersName, setOthersName] = useState<string | null>(null);
  const { requestClose, discardDialog } = useDiscardClose(name !== (process?.name ?? ''), onClose);

  const trimmed = name.trim();
  const localError =
    trimmed === ''
      ? m.nameRequired
      : [...trimmed].length > MAX_LENGTH.processName
        ? m.nameLong
        : null;
  const error = serverError ?? (touched ? localError : null);
  const isAdd = process === undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTouched(true);
    setFormError(null);
    if (localError) return;
    setBusy(true);
    try {
      if (process) {
        await apiFetch(apiPath`/processes/${process.id}`, {
          method: 'PATCH',
          body: { version, name: trimmed },
        });
      } else {
        await apiFetch(apiPath`/projects/${projectId}/processes`, {
          method: 'POST',
          body: { name: trimmed },
        });
      }
      notifications.show({ message: isAdd ? m.added : m.renamed, color: 'green' });
      onDone();
    } catch (err) {
      setBusy(false);
      if (isApiError(err) && err.code === 'VERSION_CONFLICT') {
        setConflict(err);
      } else if (
        isApiError(err) &&
        err.code === 'VALIDATION_FAILED' &&
        err.errors.some((x) => x.code === 'INVALID_FORMAT')
      ) {
        setServerError(messages.common.invalidChars);
      } else if (isApiError(err) && err.code === 'PROJECT_ARCHIVED') {
        onArchived();
        setFormError({ message: messages.common.archived.body });
      } else if (isApiError(err) && err.code === 'DUPLICATE_VALUE') {
        setServerError(m.nameDuplicate);
      } else if (isApiError(err) && err.code === 'VALIDATION_FAILED') {
        setServerError(err.errors[0]?.message ?? m.nameRequired);
      } else setFormError(describeApiError(err));
    }
  };

  const inputId = 'process-name';
  return (
    <>
      <AppModal
        opened
        onClose={busy ? () => undefined : requestClose}
        title={isAdd ? m.addTitle : m.renameTitle}
        closeOnClickOutside={false}
        withCloseButton={false}
        centered
      >
        <FormAlert tone="error" error={formError} />
        <form onSubmit={(e) => void submit(e)} noValidate>
          <TextInput
            id={inputId}
            label={`${m.nameLabel}${messages.common.requiredMark}`}
            value={name}
            error={error ? `${messages.auth.form.errorMark}${error}` : undefined}
            onChange={(e) => {
              setName(e.currentTarget.value);
              setServerError(null);
              setOthersName(null);
            }}
            onBlur={() => setTouched(true)}
            autoComplete="off"
            aria-required
            aria-describedby={othersName !== null ? 'process-name-others' : undefined}
            data-autofocus
          />
          {othersName !== null && othersName !== name ? (
            <OthersChangedNote latest={othersName} id="process-name-others" />
          ) : null}
          <Group justify="flex-end" mt="lg" gap="sm">
            <Button type="button" variant="default" onClick={requestClose} disabled={busy}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
              {busy ? (isAdd ? m.busyAdd : m.busyRename) : isAdd ? m.submitAdd : m.submitRename}
            </Button>
          </Group>
        </form>
      </AppModal>
      {conflict ? (
        <ConflictDialog
          conflict={conflict.conflict}
          what={m.conflictWhat}
          operation={m.renameOp(process?.name ?? '', trimmed)}
          keepHint
          onReload={() => {
            setConflict(null);
            onReload();
          }}
          onClose={() => {
            setConflict(null);
            void onRefetch().then((latest) => {
              const mine = latest?.find((x) => x.id === process?.id);
              if (mine) {
                setVersion(mine.version);
                // 利用者が名前を変えていなければ最新に合わせる。変えていて、他の人も変えていれば、上書きの注意を出す
                if (name === baseName) setName(mine.name);
                else if (mine.name !== baseName && mine.name !== name) setOthersName(mine.name);
                setBaseName(mine.name);
              } else if (latest) onReload(); // 他の人が削除した：戻る先がない
            });
          }}
        />
      ) : null}
      {discardDialog}
    </>
  );
}

type DeleteState = {
  process: ProcessListItem;
  stage: 'confirm' | 'moveTasks';
  taskCount: number;
} | null;

/**
 * SCR-11 の工程。上から順に表示し、ドラッグ（PC）か ↑↓ ボタンで並べ替える。
 * 並べ替え・追加・名前の変更・削除はその場で保存する（保存ボタンはない。設計 7.11）。
 * 所属タスクのある工程の削除は、ダイアログで『工程なし』へ移して削除するかを選ばせる（DES-008）。
 */
export function ProcessesPanel({
  projectId,
  editable,
  archived,
  isAdmin,
}: {
  projectId: string;
  editable: boolean;
  archived: boolean;
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const query = useQuery(processesQuery(projectId));
  const items: ProcessListItem[] = [...(query.data?.items ?? [])].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );

  const [dialog, setDialog] = useState<{ process?: ProcessListItem } | null>(null);
  const [del, setDel] = useState<DeleteState>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delError, setDelError] = useState<ErrorText | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorText | null>(null);
  const [conflict, setConflict] = useState<{ error: ApiError; operation: string } | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: processesKey(projectId) });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
  };
  const onArchived = () => void queryClient.invalidateQueries({ queryKey: projectKey(projectId) });

  // 並べ替えは先に見た目を動かし（楽観的な更新）、409・400 では元の並びへ戻す（設計 5.4。RV2-007）
  const reorder = async (from: number, to: number) => {
    if (busy || from === to) return;
    const previous = queryClient.getQueryData<{ items: ProcessListItem[] }>(
      processesKey(projectId),
    );
    const next = moveItem(items, from, to);
    queryClient.setQueryData(processesKey(projectId), {
      items: next.map((p, i) => ({ ...p, sortOrder: i + 1 })),
    });
    setBusy(true);
    setError(null);
    const rollback = () => queryClient.setQueryData(processesKey(projectId), previous);
    try {
      const res = await apiFetch<{ items: Process[] }>(
        apiPath`/projects/${projectId}/processes/order`,
        {
          method: 'PUT',
          body: { items: next.map((p) => ({ id: p.id, version: p.version })) },
        },
      );
      // 応答には件数がないことがある。画面の件数は、いまの値を引き継ぐ
      const counts = new Map(items.map((p) => [p.id, p.taskCount]));
      queryClient.setQueryData(processesKey(projectId), {
        items: res.items.map((p) => ({
          ...p,
          taskCount: (p as Partial<ProcessListItem>).taskCount ?? counts.get(p.id) ?? 0,
        })),
      });
    } catch (e) {
      rollback();
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
        setConflict({ error: e, operation: m.reorderOp });
      } else if (isApiError(e) && e.code === 'PROJECT_ARCHIVED') {
        setError({ message: messages.common.archived.body });
        onArchived();
      } else if (isApiError(e) && e.errors.some((x) => x.code === 'ORDER_MISMATCH')) {
        // 他の操作で工程が増減した（API 4.3 #30：全件を送る）。最新の並びに取り直す
        setError({ message: m.orderStale });
        refresh();
      } else setError(describeApiError(e));
    } finally {
      setBusy(false);
    }
  };

  const startDelete = (p: ProcessListItem) => {
    setDelError(null);
    // 件数は一覧にある（#28）が、確認のあとの 409 PROCESS_HAS_TASKS の件数（最新）を優先する
    setDel({ process: p, stage: 'confirm', taskCount: p.taskCount });
  };

  const runDelete = async () => {
    if (!del) return;
    setDelBusy(true);
    setDelError(null);
    try {
      await apiFetch(apiPath`/processes/${del.process.id}`, {
        method: 'DELETE',
        query: {
          version: del.process.version,
          moveTasksToNone: del.stage === 'moveTasks' ? true : undefined,
        },
      });
      setDel(null);
      refresh();
      notifications.show({ message: m.removed, color: 'green' });
    } catch (e) {
      if (isApiError(e) && e.code === 'PROCESS_HAS_TASKS') {
        setDel({
          process: del.process,
          stage: 'moveTasks',
          taskCount: e.taskCount ?? del.taskCount,
        });
      } else if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
        const op = m.removeOp(del.process.name);
        setDel(null);
        setConflict({ error: e, operation: op });
      } else if (isApiError(e) && e.code === 'PROJECT_ARCHIVED') {
        setDelError({ message: messages.common.archived.body });
        onArchived();
      } else if (isApiError(e) && e.status === 404) {
        // すでに削除されている：一覧を取り直すだけ
        setDel(null);
        refresh();
      } else setDelError(describeApiError(e));
    } finally {
      setDelBusy(false);
    }
  };

  const onDragStart = (e: DragEvent, index: number) => {
    setDragFrom(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };
  const onDrop = (e: DragEvent, index: number) => {
    e.preventDefault();
    const from = dragFrom;
    setDragFrom(null);
    setDragOver(null);
    if (from !== null) void reorder(from, index);
  };

  return (
    <div>
      <FormAlert tone="error" error={error} />
      {editable ? <Text size="sm">{m.help}</Text> : null}
      {isAdmin && !editable && archived ? <Text size="sm">{m.archivedReason}</Text> : null}

      {query.isPending ? (
        <LoadingRows label={messages.loading} rows={3} />
      ) : query.isError && !query.data ? (
        <LoadErrorCard
          message={messages.common.loadFailed(messages.projects.detail.sections.processes)}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : items.length === 0 ? (
        <Text mt="sm">{m.empty}</Text>
      ) : (
        <ul className="plain-list" aria-label={m.tableLabel}>
          {items.map((p, i) => (
            <li
              key={p.id}
              className={dragOver === i ? 'reorder-row drag-over' : 'reorder-row'}
              onDragOver={(e) => {
                if (dragFrom === null) return;
                e.preventDefault();
                setDragOver(i);
              }}
              onDrop={(e) => onDrop(e, i)}
            >
              {editable ? (
                <span
                  className="drag-handle"
                  draggable={!busy}
                  role="img"
                  aria-label={m.handleLabel(p.name)}
                  data-testid={`process-handle-${i}`}
                  onDragStart={(e) => onDragStart(e, i)}
                  onDragEnd={() => {
                    setDragFrom(null);
                    setDragOver(null);
                  }}
                >
                  ⋮⋮
                </span>
              ) : null}
              <span className="grow">
                <bdi>{p.name}</bdi>
              </span>
              <Text size="sm" component="span">
                {m.taskCount(p.taskCount)}
              </Text>
              {editable ? (
                <Group gap="xs">
                  <Button
                    size="compact-sm"
                    variant="default"
                    aria-label={m.upLabel(p.name)}
                    disabled={busy || i === 0}
                    onClick={() => void reorder(i, i - 1)}
                  >
                    {m.up}
                  </Button>
                  <Button
                    size="compact-sm"
                    variant="default"
                    aria-label={m.downLabel(p.name)}
                    disabled={busy || i === items.length - 1}
                    onClick={() => void reorder(i, i + 1)}
                  >
                    {m.down}
                  </Button>
                  <Button
                    size="compact-sm"
                    variant="default"
                    aria-label={m.renameLabel(p.name)}
                    onClick={() => setDialog({ process: p })}
                  >
                    {m.rename}
                  </Button>
                  <Button
                    size="compact-sm"
                    variant="default"
                    color="red"
                    aria-label={m.removeLabel(p.name)}
                    onClick={() => startDelete(p)}
                  >
                    {m.remove}
                  </Button>
                </Group>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {editable ? (
        <Button mt="md" variant="default" onClick={() => setDialog({})}>
          {m.add}
        </Button>
      ) : null}

      {dialog ? (
        <ProcessNameDialog
          key={dialog.process?.id ?? 'new'}
          projectId={projectId}
          process={dialog.process}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            refresh();
          }}
          onRefetch={async () => (await query.refetch()).data?.items}
          onReload={() => {
            setDialog(null);
            void query.refetch();
          }}
          onArchived={onArchived}
        />
      ) : null}

      <ConfirmDialog
        opened={del !== null}
        title={m.confirmTitle(del?.process.name ?? '')}
        runLabel={del?.stage === 'moveTasks' ? m.moveRun : m.confirmRun}
        busyLabel={del?.stage === 'moveTasks' ? m.moveBusy : m.confirmBusy}
        busy={delBusy}
        danger
        onRun={() => void runDelete()}
        onCancel={() => setDel(null)}
        error={<FormAlert tone="error" error={delError} />}
      >
        <Text>
          {del?.stage === 'moveTasks' ? m.hasTasks(del.process.name, del.taskCount) : m.confirmBody}
        </Text>
      </ConfirmDialog>

      {conflict ? (
        <ConflictDialog
          conflict={conflict.error.conflict}
          what={m.conflictWhat}
          operation={conflict.operation}
          onReload={() => {
            setConflict(null);
            void query.refetch();
          }}
          onClose={() => setConflict(null)}
        />
      ) : null}
    </div>
  );
}
