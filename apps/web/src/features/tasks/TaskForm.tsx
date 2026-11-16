import { Alert, Button, NativeSelect, Progress, Text, TextInput, Textarea } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch, apiPath } from '../../api/client';
import { isApiError, type ApiError } from '../../api/problem';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { CopyButton } from '../../components/CopyButton';
import { FormAlert } from '../../components/FormAlert';
import { FormErrorSummary } from '../../components/FormErrorSummary';
import { OthersChangedNote } from '../../components/OthersChangedNote';
import { useDiscardClose, useUnsavedGuard } from '../../hooks/useDiscardGuard';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { formatDateTime } from '../../lib/datetime';
import { useValidatedForm } from '../../lib/form';
import { messages } from '../../messages';
import type { ProjectListItem } from '../../shared';
import {
  directoryQuery,
  fetchTask,
  invalidateTaskViews,
  membersQuery,
  projectProcessesQuery,
} from './api';
import { recordOwnWrite } from '../sync/ownWrites';
import { useStatuses, Variance } from './parts';
import { formatDate, toHalfWidth, varianceOf } from './rules';
import { showValue, TaskConflictDialog, type ValueNames } from './TaskConflictDialog';
import {
  createBody,
  fieldKeyOf,
  patchBody,
  serverMessageOf,
  TASK_KEYS,
  toTaskValues,
  validateTask,
  type TaskKey,
  type TaskValues,
} from './taskValues';
import type { Task } from './types';

const t = messages.tasks.detail;

export interface TaskFormProps {
  /** 編集：取得済みのタスク。登録：undefined */
  task?: Task | undefined;
  initial: TaskValues;
  projects: readonly ProjectListItem[];
  /** 編集できる権限（管理者・担当者）か */
  canWrite: boolean;
  canDelete: boolean;
  /** アーカイブ中のプロジェクトのタスクか */
  archived: boolean;
  /** 閉じる（保存・削除の成功のあと、またはキャンセル）。入力が変わっていれば、呼び出し前に破棄の確認を出す */
  onClose: () => void;
  /** 閉じる要求の登録（Esc・×・枠の外の操作など。破棄の確認を通す） */
  registerRequestClose?: ((fn: () => void) => void) | undefined;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  /** 開いている間に取り直した最新のタスク（変更確認で他の人の更新を知ったとき。フォームには入れない。設計 5.3） */
  remoteLatest?: Task | undefined;
  /** 取り直したら削除されていた（404） */
  remoteGone?: boolean | undefined;
}

const ID_PREFIX = 'task';

/**
 * SCR-09 の入力（設計 7.9）。登録と編集で共通。
 * 競合（409）の扱い（7.9.6・5.4）：項目の比較の表を出し、［閉じる］では変えた項目だけ入力を残して、
 * 次の保存は変えた項目だけを最新の版番号で送る。両方が変えた項目には「他の人も変更しました」を出す。
 */
export function TaskForm({
  task,
  initial,
  projects,
  canWrite,
  canDelete,
  archived: archivedInitial,
  onClose,
  registerRequestClose,
  onDirtyChange,
  remoteLatest,
  remoteGone = false,
}: TaskFormProps) {
  const isCreate = task === undefined;
  const client = useQueryClient();
  const { statuses } = useStatuses();

  const form = useValidatedForm<TaskKey>(initial, (v) => validateTask(v, { isCreate }), ID_PREFIX);
  const v = form.values;

  const [version, setVersion] = useState(task?.version ?? 0);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ErrorText | null>(null);
  const [conflict, setConflict] = useState<{ error: ApiError; latest: Task | null } | null>(null);
  const [goneLocal, setGone] = useState(false);
  const gone = goneLocal || remoteGone;
  const [archived, setArchived] = useState(archivedInitial);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [projectNote, setProjectNote] = useState(false);
  const [latestTask, setLatestTask] = useState<Task | null>(task ?? null);

  const guard = useUnsavedGuard(form.dirty && !busy);
  const { requestClose, discardDialog } = useDiscardClose(form.dirty, onClose);
  useEffect(() => {
    registerRequestClose?.(requestClose);
  }, [registerRequestClose, requestClose]);
  useEffect(() => {
    onDirtyChange?.(form.dirty);
  }, [onDirtyChange, form.dirty]);

  const editable = canWrite && !archived && !gone;
  // 他の人がこのタスクを更新した（変更確認で取り直した版が、開いている版より新しい）。入力は消さない
  const otherUpdated =
    !isCreate && !gone && remoteLatest !== undefined && remoteLatest.version > version
      ? remoteLatest
      : null;
  const loadRemote = () => {
    if (!remoteLatest) return;
    form.reset(toTaskValues(remoteLatest));
    setVersion(remoteLatest.version);
    setLatestTask(remoteLatest);
  };
  const updatedBand = otherUpdated ? (
    <Alert color="yellow" role="status" mb="sm" data-testid="task-updated-band">
      <Text size="sm">
        <span aria-hidden="true">⚠ </span>
        <bdi>
          {otherUpdated.lastUpdatedBy
            ? messages.sync.taskUpdatedBy(
                otherUpdated.lastUpdatedBy.displayName,
                formatDateTime(otherUpdated.updatedAt),
                editable,
              )
            : messages.sync.taskUpdatedByUnknown(formatDateTime(otherUpdated.updatedAt), editable)}
        </bdi>
      </Text>
      <Button size="compact-sm" variant="default" mt="xs" onClick={loadRemote}>
        {messages.sync.loadLatest}
      </Button>
    </Alert>
  ) : null;

  // 選択肢：プロジェクトの工程・メンバー
  const projectId = v.projectId;
  const members = useQuery({ ...membersQuery(projectId), enabled: projectId !== '' });
  const processes = useQuery({ ...projectProcessesQuery(projectId), enabled: projectId !== '' });
  const directory = useQuery({ ...directoryQuery, enabled: !isCreate });

  const memberItems = members.data?.items ?? [];
  const userName = (id: string): string => {
    const m = memberItems.find((x) => x.user.id === id)?.user;
    if (m) return m.displayName;
    const d = directory.data?.items.find((x) => x.id === id);
    if (d) return d.displayName;
    const cur = [latestTask?.plannedAssignee, latestTask?.actualAssignee].find((x) => x?.id === id);
    return cur?.displayName ?? id;
  };
  const names: ValueNames = {
    status: (id) => statuses.find((s) => s.id === id)?.name ?? id,
    process: (id) => processes.data?.items.find((p) => p.id === id)?.name ?? id,
    user: userName,
  };

  const assigneeOptions = (current: string) => {
    const opts = memberItems
      .filter((x) => x.user.isActive)
      .map((x) => ({ value: x.user.id, label: x.user.displayName }));
    // 現在の担当者が無効ユーザー（またはメンバーから外れた人）なら「（無効）」付きで残す
    if (current !== '' && !opts.some((o) => o.value === current)) {
      opts.push({
        value: current,
        label: `${userName(current)}${messages.tasks.assignee.inactive}`,
      });
    }
    return [{ value: '', label: messages.tasks.assignee.unset }, ...opts];
  };

  const variance = varianceOf(v.plannedHours, v.actualHours);
  const selectedStatus = statuses.find((s) => s.id === v.statusId);

  // ---- 入力の連動（7.9.3・7.9.4） ----
  const onStatus = (id: string) => {
    form.setValue('statusId', id);
    if (statuses.find((s) => s.id === id)?.isDone) form.setValue('progress', '100');
  };
  const onProject = (id: string) => {
    form.setValue('projectId', id);
    form.setValue('processId', '');
    if (v.plannedAssigneeId !== '' || v.actualAssigneeId !== '') {
      form.setValue('plannedAssigneeId', '');
      form.setValue('actualAssigneeId', '');
      setProjectNote(true);
    }
  };
  const setDate = (k: 'plannedStartDate' | 'plannedEndDate', value: string) => {
    form.setValue(k, value);
    // 反対の欄も再検査する（誤りが直ったら両方の誤りが消える）
    form.blur(k === 'plannedStartDate' ? 'plannedEndDate' : 'plannedStartDate');
  };

  // ---- 保存 ----
  const latestValuesOf = (latest: Task) => toTaskValues(latest);

  const loadLatestTask = async (error: ApiError): Promise<Task | null> => {
    const current = error.conflict?.current as Task | null | undefined;
    if (current && typeof current === 'object' && 'version' in current) return current;
    try {
      return await fetchTask(task?.id ?? '');
    } catch {
      return null;
    }
  };

  const fail = async (e: unknown) => {
    if (!isApiError(e)) {
      setFormError(describeApiError(e));
      return;
    }
    if (e.code === 'VERSION_CONFLICT') {
      if (e.conflict?.deleted) {
        setGone(true);
        return;
      }
      const latest = await loadLatestTask(e);
      if (!latest) setFormError({ message: t.refetchFailed });
      else setConflict({ error: e, latest });
    } else if (e.status === 404) {
      setGone(true);
    } else if (e.code === 'PROJECT_ARCHIVED') {
      setArchived(true);
      setFormError({ message: t.archivedNow });
    } else if (e.status === 403 && e.code === 'FORBIDDEN') {
      setFormError({ message: t.forbidden });
    } else if (e.status === 400 && e.errors.length > 0) {
      const out: Partial<Record<TaskKey, string>> = {};
      for (const fe of e.errors) {
        const k = fieldKeyOf(fe.field);
        if (k && !out[k]) out[k] = serverMessageOf(k, fe.code, fe.message);
      }
      if (Object.keys(out).length > 0) {
        form.setServerErrors(out);
        const first = TASK_KEYS.find((k) => out[k]);
        if (first) window.setTimeout(() => form.focusField(first), 0);
      } else setFormError(describeApiError(e));
    } else if (e.isNetworkError) {
      setFormError({ message: t.saveFailedNetwork });
    } else {
      setFormError(describeApiError(e));
    }
  };

  const submit = async (ev?: FormEvent) => {
    ev?.preventDefault();
    if (busy || !editable) return;
    setFormError(null);
    if (!form.validateAll()) return;
    if (!isCreate && form.changed.length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      let savedId = task?.id;
      if (isCreate) {
        const created = await apiFetch<Task>('/tasks', { method: 'POST', body: createBody(v) });
        savedId = created.id;
        recordOwnWrite(created.id, created.version);
      } else {
        const saved = await apiFetch<Task>(apiPath`/tasks/${task.id}`, {
          method: 'PATCH',
          body: patchBody(v, form.changed, version),
        });
        recordOwnWrite(task.id, saved.version);
      }
      void invalidateTaskViews(client, savedId);
      notifications.show({ message: isCreate ? t.created : t.saved, color: 'green' });
      guard.bypass();
      onClose();
    } catch (e) {
      await fail(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!task) return;
    setBusy(true);
    try {
      await apiFetch(apiPath`/tasks/${task.id}`, { method: 'DELETE', query: { version } });
      recordOwnWrite(task.id, null);
      void invalidateTaskViews(client, task.id);
      notifications.show({ message: t.deleted, color: 'green' });
      guard.bypass();
      setConfirmDelete(false);
      onClose();
    } catch (e) {
      setConfirmDelete(false);
      await fail(e);
    } finally {
      setBusy(false);
    }
  };

  // ---- 競合のダイアログの操作（7.9.6） ----
  const closeConflict = () => setConflict(null);
  const latestVersionOf = (latest: Task) => latest.version;
  const onLoadAdopted = (values: TaskValues) => {
    if (!conflict?.latest) return;
    form.adopt(values, latestValuesOf(conflict.latest));
    setVersion(latestVersionOf(conflict.latest));
    setLatestTask(conflict.latest);
    closeConflict();
  };
  const onLoadLatest = () => {
    if (!conflict?.latest) return;
    form.reset(latestValuesOf(conflict.latest));
    setVersion(latestVersionOf(conflict.latest));
    setLatestTask(conflict.latest);
    closeConflict();
  };
  const onKeep = () => {
    if (!conflict?.latest) return;
    // 変えた項目だけ入力を残し、変えていない項目と基準・版番号は最新にする（RV2-001）
    form.rebase(latestValuesOf(conflict.latest));
    setVersion(latestVersionOf(conflict.latest));
    setLatestTask(conflict.latest);
    closeConflict();
  };

  // ---- 表示 ----
  const note = (k: TaskKey) => {
    const latest = form.othersChanged[k];
    return latest !== undefined ? (
      <OthersChangedNote latest={showValue(k, latest, names)} id={`${form.fieldId(k)}-others`} />
    ) : null;
  };
  const describedBy = (k: TaskKey) =>
    form.othersChanged[k] !== undefined ? `${form.fieldId(k)}-others` : undefined;

  const text = (
    k: TaskKey,
    extra: {
      type?: string;
      inputMode?: 'decimal' | 'numeric';
      required?: boolean;
      max?: number;
    } = {},
  ) => {
    const { onChange, onBlur, ...rest } = form.fieldProps(k);
    const label = t.label[k as keyof typeof t.label];
    return (
      <div>
        <TextInput
          {...rest}
          label={`${label}${extra.required ? messages.common.requiredMark : ''}`}
          type={extra.type ?? 'text'}
          inputMode={extra.inputMode}
          autoComplete="off"
          aria-required={extra.required || undefined}
          aria-describedby={describedBy(k)}
          onChange={(e) => {
            onChange(e);
          }}
          onBlur={onBlur}
        />
        {note(k)}
      </div>
    );
  };

  const clearable = (
    k: 'plannedStartDate' | 'plannedEndDate' | 'actualStartAt' | 'actualEndAt',
  ) => {
    const label = t.label[k];
    const { onChange, onBlur, ...rest } = form.fieldProps(k);
    return (
      <div>
        <div className="field-row">
          <TextInput
            {...rest}
            label={label}
            type={k.startsWith('actual') ? 'datetime-local' : 'date'}
            aria-describedby={describedBy(k)}
            onChange={(e) => {
              if (k === 'plannedStartDate' || k === 'plannedEndDate')
                setDate(k, e.currentTarget.value);
              else onChange(e);
            }}
            onBlur={onBlur}
          />
          <Button
            type="button"
            variant="default"
            size="compact-sm"
            className="clear-btn"
            aria-label={t.clearOf(label)}
            onClick={() =>
              k === 'plannedStartDate' || k === 'plannedEndDate'
                ? setDate(k, '')
                : form.setValue(k, '')
            }
          >
            {t.clear}
          </Button>
        </div>
        {note(k)}
      </div>
    );
  };

  const select = (
    k: TaskKey,
    data: { value: string; label: string }[],
    onChange: (value: string) => void,
    required = false,
  ) => {
    const err = form.errors[k];
    return (
      <div>
        <NativeSelect
          id={form.fieldId(k)}
          label={`${t.label[k as keyof typeof t.label]}${required ? messages.common.requiredMark : ''}`}
          data={data}
          value={v[k]}
          error={err ? `${messages.auth.form.errorMark}${err}` : undefined}
          aria-required={required || undefined}
          aria-describedby={describedBy(k)}
          onChange={(e) => onChange(e.currentTarget.value)}
          onBlur={() => form.blur(k)}
        />
        {note(k)}
      </div>
    );
  };

  const projectName = projects.find((p) => p.id === v.projectId)?.name ?? task?.project.name ?? '';
  const progressNum = Math.min(100, Math.max(0, Number(toHalfWidth(v.progress)) || 0));
  const memoLen = [...v.memo].length;

  if (!editable) {
    // 閲覧：入力欄を文字表示にする
    const rows: [string, ReactNode][] = [
      [t.label.name, <bdi key="n">{v.name}</bdi>],
      [t.label.projectId, <bdi key="p">{projectName}</bdi>],
      [
        t.label.processId,
        v.processId ? <bdi key="pr">{names.process(v.processId)}</bdi> : t.noProcess,
      ],
      [t.label.statusId, names.status(v.statusId)],
      [t.label.plannedStartDate, formatDate(v.plannedStartDate || null)],
      [t.label.plannedEndDate, formatDate(v.plannedEndDate || null)],
      [t.label.plannedHours, v.plannedHours === '' ? '—' : `${v.plannedHours}h`],
      [t.label.actualHours, v.actualHours === '' ? '—' : `${v.actualHours}h`],
      [t.label.variance, <Variance key="v" value={variance} />],
      [
        t.label.plannedAssigneeId,
        v.plannedAssigneeId ? <bdi key="pa">{userName(v.plannedAssigneeId)}</bdi> : '—',
      ],
      [
        t.label.actualAssigneeId,
        v.actualAssigneeId ? <bdi key="aa">{userName(v.actualAssigneeId)}</bdi> : '—',
      ],
      [
        t.label.actualStartAt,
        v.actualStartAt ? showValue('actualStartAt', v.actualStartAt, names) : '—',
      ],
      [t.label.actualEndAt, v.actualEndAt ? showValue('actualEndAt', v.actualEndAt, names) : '—'],
      [t.label.progress, `${v.progress}%`],
      [
        t.label.memo,
        <span key="m" style={{ whiteSpace: 'pre-wrap' }}>
          <bdi>{v.memo === '' ? '—' : v.memo}</bdi>
        </span>,
      ],
    ];
    return (
      <div>
        {gone ? (
          <Alert color="red" role="alert" mb="sm">
            {remoteGone
              ? `${messages.sync.taskDeleted}${messages.sync.taskDeletedHint}`
              : t.deletedBand}
          </Alert>
        ) : (
          <Alert color="gray" role="status" mb="sm">
            {archived ? t.archivedBand : t.readOnlyBand}
          </Alert>
        )}
        {updatedBand}
        <FormAlert tone="error" error={formError} />
        <dl className="detail-list">
          {rows.map(([label, value]) => (
            <div key={label} className="detail-row">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <MetaLines task={latestTask ?? task} />
        <Button mt="md" variant="default" onClick={onClose}>
          {t.close}
        </Button>
      </div>
    );
  }

  return (
    // Ctrl＋Enter でも保存する（設計 7.9.6）
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <form
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        // ダイアログ（Portal で外に出ていても React のイベントは親へ伝わる）の中では保存しない（RV3-007）
        if (conflict || confirmDelete || !e.currentTarget.contains(e.target as Node)) return;
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
      }}
      noValidate
      className="task-panel-form"
    >
      {updatedBand}
      <FormAlert tone="error" error={formError} />
      <FormErrorSummary items={form.errorList} fieldId={form.fieldId} />

      <fieldset>
        <legend>{t.section.basic}</legend>
        {text('name', { required: true })}
        {isCreate ? (
          select(
            'projectId',
            [
              { value: '', label: t.pickProject },
              ...projects.filter((p) => !p.isArchived).map((p) => ({ value: p.id, label: p.name })),
            ],
            onProject,
            true,
          )
        ) : (
          <Text size="sm">
            {t.label.projectId}：<bdi>{projectName}</bdi> {t.fixedProject}
          </Text>
        )}
        {projectNote ? (
          <Text size="sm" role="status" aria-live="polite">
            {t.projectChanged}
          </Text>
        ) : null}
        {select(
          'processId',
          [
            { value: '', label: t.noProcess },
            ...(processes.data?.items ?? []).map((p) => ({ value: p.id, label: p.name })),
          ],
          (x) => form.setValue('processId', x),
        )}
        {select(
          'statusId',
          [
            ...(v.statusId === '' ? [{ value: '', label: '' }] : []),
            ...statuses.map((s) => ({ value: s.id, label: `${s.isDone ? '✓ ' : ''}${s.name}` })),
          ],
          onStatus,
          true,
        )}
      </fieldset>

      <fieldset>
        <legend>{t.section.schedule}</legend>
        <div className="field-row">
          {clearable('plannedStartDate')}
          {clearable('plannedEndDate')}
        </div>
      </fieldset>

      <fieldset>
        <legend>{t.section.hours}</legend>
        <div className="field-row">
          {text('plannedHours', { inputMode: 'decimal' })}
          {text('actualHours', { inputMode: 'decimal' })}
        </div>
        <Text size="sm" role="status">
          {t.label.variance}：<Variance value={variance} />
        </Text>
      </fieldset>

      <fieldset>
        <legend>{t.section.assignee}</legend>
        <div className="field-row">
          {select('plannedAssigneeId', assigneeOptions(v.plannedAssigneeId), (x) =>
            form.setValue('plannedAssigneeId', x),
          )}
          {select('actualAssigneeId', assigneeOptions(v.actualAssigneeId), (x) =>
            form.setValue('actualAssigneeId', x),
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>{t.section.actual}</legend>
        <div className="field-row">
          {clearable('actualStartAt')}
          {clearable('actualEndAt')}
        </div>
        {text('progress', { inputMode: 'numeric' })}
        <Progress value={progressNum} aria-hidden="true" />
        {selectedStatus?.isDone ? (
          <Text size="sm" role="status">
            {t.doneProgress}
          </Text>
        ) : null}
        <div>
          <Textarea
            id={form.fieldId('memo')}
            label={t.label.memo}
            autosize
            minRows={3}
            value={v.memo}
            error={
              form.errors.memo ? `${messages.auth.form.errorMark}${form.errors.memo}` : undefined
            }
            aria-describedby={[describedBy('memo'), `${form.fieldId('memo')}-caution`]
              .filter(Boolean)
              .join(' ')}
            onChange={(e) => form.setValue('memo', e.currentTarget.value)}
            onBlur={() => form.blur('memo')}
          />
          <Text size="xs" id={`${form.fieldId('memo')}-caution`}>
            {t.memoCaution}
          </Text>
          <Text size="xs" aria-live="polite">
            {t.memoCount(memoLen)}
          </Text>
          {note('memo')}
        </div>
      </fieldset>

      <MetaLines task={latestTask ?? task} />

      <div className="sticky-actions">
        <Button type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
          {busy ? t.saving : t.save}
        </Button>
        <Button type="button" variant="default" disabled={busy} onClick={requestClose}>
          {t.cancel}
        </Button>
        {canDelete && !isCreate ? (
          <Button
            type="button"
            color="red"
            variant="outline"
            ml="auto"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
          >
            {t.delete}
          </Button>
        ) : null}
      </div>

      {conflict?.latest ? (
        <TaskConflictDialog
          who={
            conflict.error.conflict?.lastUpdatedBy?.displayName ??
            conflict.latest.lastUpdatedBy.displayName
          }
          at={conflict.error.conflict?.lastUpdatedAt ?? conflict.latest.updatedAt}
          mine={v}
          baseline={form.baseline}
          latest={latestValuesOf(conflict.latest)}
          names={names}
          onLoadAdopted={onLoadAdopted}
          onLoadLatest={onLoadLatest}
          onKeep={onKeep}
        />
      ) : null}
      <ConfirmDialog
        opened={confirmDelete}
        title={t.deleteTitle}
        runLabel={t.deleteRun}
        busyLabel={t.deleting}
        cancelLabel={t.cancelDelete}
        danger
        busy={busy}
        onRun={() => void remove()}
        onCancel={() => setConfirmDelete(false)}
      >
        <Text>
          <bdi>{t.deleteBody(v.name.trim() || task?.name || '')}</bdi>
        </Text>
      </ConfirmDialog>
      {discardDialog}
      {guard.dialog}
    </form>
  );
}

function MetaLines({ task }: { task: Task | undefined }) {
  if (!task) return null;
  return (
    <Text size="xs" component="div">
      {t.taskId} <code>{task.id.slice(0, 8)}…</code> <CopyButton value={task.id} />
      <br />
      {t.createdBy} <bdi>{task.createdBy.displayName}</bdi> {formatDateTime(task.createdAt)}
      <br />
      {t.updatedBy} <bdi>{task.lastUpdatedBy.displayName}</bdi> {formatDateTime(task.updatedAt)}
    </Text>
  );
}
