import { Alert, Button, Checkbox, Group, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type DragEvent } from 'react';
import { apiFetch } from '../../api/client';
import { isApiError, type ApiError } from '../../api/problem';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ConflictDialog } from '../../components/ConflictDialog';
import { FormAlert } from '../../components/FormAlert';
import { FormErrorSummary } from '../../components/FormErrorSummary';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { moveItem } from '../../lib/reorder';
import { stateColor } from '../../lib/stateColor';
import { messages } from '../../messages';
import {
  MAX_LENGTH,
  STATUS_COUNT,
  type BulkCategoriesResponse,
  type BulkStatusesResponse,
  type SettingsResponse,
} from '../../shared';
import { fetchSettings, pickItems, SETTINGS_KEY } from './api';
import { deletedButChanged, rebaseDraft } from './rebase';

const c = messages.settings.common;

export type ListKind = 'status' | 'category';

/** サーバーの1件（状態・区分で共通の部分） */
export interface ServerItem {
  id: string;
  name: string;
  version: number;
  /** 状態だけ */
  isDone?: boolean;
  /** 状態：タスク件数、区分：プロジェクト件数（管理者だけに返る） */
  count?: number | undefined;
}

interface Row {
  /** 画面内の識別子。既存は id、追加した行は new-N */
  key: string;
  id: string | null;
  name: string;
  isDone: boolean;
  count: number | undefined;
}

const toRows = (items: readonly ServerItem[]): Row[] =>
  items.map((i) => ({
    key: i.id,
    id: i.id,
    name: i.name,
    isDone: i.isDone ?? false,
    count: i.count,
  }));

const signature = (rows: readonly Row[]) =>
  JSON.stringify(rows.map((r) => [r.id, r.name.trim(), r.isDone]));

/** 重複の判定だけに使う（全角・半角の違いを同じとみなす）。送る値は前後の空白を除くだけ（RV2-014） */
const dupKey = (s: string) => s.normalize('NFKC').trim();

const CONFIG = {
  status: {
    path: '/settings/statuses',
    max: MAX_LENGTH.statusName,
    minCount: STATUS_COUNT.min,
    maxCount: STATUS_COUNT.max,
  },
  category: {
    path: '/settings/categories',
    max: MAX_LENGTH.categoryName,
    minCount: 0,
    maxCount: Number.POSITIVE_INFINITY,
  },
} as const;

/**
 * SCR-15 の状態タブ・区分タブ（設計 7.15.1・7.15.2）。保存の単位はタブごと（［変更を保存］）。
 * 追加・名前・完了扱い・並べ替え・削除はすべて下書きで持ち、［変更を保存］で1回の要求（PUT。望ましい一覧の全体を
 * 順に送る。原子的：409・400 なら何も反映されない）で反映する（RV2-002）。
 * 状態の保存は、変更の要約を確認ダイアログ（5.7）で見せてから行う。
 * 各行の版番号は、利用者が見た一覧（基準）のもの。他の人が変えていれば 409 になる。
 * 競合の［閉じる］では、変えていない項目を最新に置き換えて、基準も最新にする（RV2-001）。
 */
export function ListTab({
  kind,
  items,
  cursor,
  onDirtyChange,
}: {
  kind: ListKind;
  items: readonly ServerItem[];
  /** 一覧を読み込んだときの設定の変更番号（GET /settings の cursor）。保存の baseCursor に使う */
  cursor: number;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const cfg = CONFIG[kind];
  const t = messages.settings;
  const isStatus = kind === 'status';

  const [base, setBase] = useState<readonly ServerItem[]>(items);
  const [baseCursor, setBaseCursor] = useState(cursor);
  const [draft, setDraft] = useState<Row[]>(() => toRows(items));
  const [seq, setSeq] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [rowServerErrors, setRowServerErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<ErrorText | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [conflict, setConflict] = useState<ApiError | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  /** 利用者が下書きで削除し、他の人が変更した行の最新の名前（RV2-016(b)。次の保存の前に知らせる） */
  const [deletedChanged, setDeletedChanged] = useState<string[]>([]);

  const dirty = signature(draft) !== signature(toRows(base));

  // 最新の一覧が変わったとき、下書きに変更がなければ置き換える（変更があれば入力を残す）
  if (items !== base && !dirty) {
    setBase(items);
    setBaseCursor(cursor);
    setDraft(toRows(items));
  }

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  // ---- 検査 ----
  const errors: Record<string, string> = {};
  const seen = new Set<string>();
  draft.forEach((r) => {
    const n = dupKey(r.name);
    if (n === '') errors[r.key] = t[isStatus ? 'statuses' : 'categories'].required;
    else if ([...r.name.trim()].length > cfg.max)
      errors[r.key] = t[isStatus ? 'statuses' : 'categories'].long;
    else if (seen.has(n)) errors[r.key] = t[isStatus ? 'statuses' : 'categories'].duplicate;
    seen.add(n);
  });
  const doneMissing = isStatus && draft.length > 0 && !draft.some((r) => r.isDone);
  if (doneMissing) errors['done'] = t.statuses.doneRequired;

  const shown = (key: string): string | undefined => {
    const server = rowServerErrors[key];
    if (server) return server;
    return submitted || touched.has(key) ? errors[key] : undefined;
  };
  const errorList = submitted
    ? Object.entries(errors).map(([field, message]) => ({ field, message }))
    : [];
  const fieldId = (key: string) => (key === 'done' ? `${kind}-done-0` : `${kind}-name-${key}`);

  // ---- 下書きの操作 ----
  const clearRowServer = (key: string) =>
    setRowServerErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  const update = (key: string, patch: Partial<Row>) => {
    setDraft((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    clearRowServer(key);
  };
  const move = (from: number, to: number) => setDraft((rows) => moveItem(rows, from, to));
  const addRow = () => {
    const key = `new-${seq}`;
    setSeq(seq + 1);
    setDraft((rows) => [
      ...rows,
      {
        key,
        id: null,
        name: isStatus ? t.statuses.newName : t.categories.newName,
        isDone: false,
        count: undefined,
      },
    ]);
  };
  const removeRow = (key: string) => setDraft((rows) => rows.filter((r) => r.key !== key));
  const revert = () => {
    setDraft(toRows(base));
    setSubmitted(false);
    setTouched(new Set());
    setRowServerErrors({});
    setFormError(null);
    setDeletedChanged([]);
  };

  // 元に戻す：入力が変わっていれば確認（設計 7.15.1・6.2）
  const [confirmRevert, setConfirmRevert] = useState(false);

  // ---- 変更の要約 ----
  const baseRows = toRows(base);
  const added = draft.filter((r) => r.id === null);
  const deleted = baseRows.filter((r) => !draft.some((d) => d.id === r.id));
  const renamed = draft.filter((r) => {
    const b = baseRows.find((x) => x.id === r.id);
    return b !== undefined && b.name.trim() !== r.name.trim();
  });
  const doneChanged = draft.filter((r) => {
    const b = baseRows.find((x) => x.id === r.id);
    return b !== undefined && b.isDone !== r.isDone;
  });
  const expectedOrder = [
    ...baseRows.filter((r) => draft.some((d) => d.id === r.id)).map((r) => r.id ?? ''),
    ...added.map(() => ''),
  ];
  const reordered = draft.map((r) => r.id ?? '').join() !== expectedOrder.join();

  const summaryParts = [
    ...(added.length ? [t.statuses.summary.added(added.length)] : []),
    ...(renamed.length ? [t.statuses.summary.renamed(renamed.length)] : []),
    ...(doneChanged.length ? [t.statuses.summary.doneChanged(doneChanged.length)] : []),
    ...(reordered ? [t.statuses.summary.reordered] : []),
    ...(deleted.length ? [t.statuses.summary.deleted(deleted.length)] : []),
  ];

  // ---- 保存 ----
  /** 最新の設定を画面の基準・下書きにする（下書きは最新で置き換える） */
  const adoptSettings = (settings: SettingsResponse) => {
    const latest = pickItems(kind, settings);
    setBase(latest);
    setBaseCursor(settings.cursor);
    setDraft(toRows(latest));
    setSubmitted(false);
    setTouched(new Set());
    setRowServerErrors({});
    setDeletedChanged([]);
  };

  const adopt = async () => adoptSettings(await fetchSettings(queryClient));

  /** 保存の応答（新しい一覧の全体）を設定のキャッシュへ書き、画面を合わせる。取り直しはしない（失敗を保存の失敗にしない） */
  const applySaved = (res: BulkStatusesResponse | BulkCategoriesResponse) => {
    const prev = queryClient.getQueryData<SettingsResponse>(SETTINGS_KEY);
    if (!prev) return;
    const next: SettingsResponse = isStatus
      ? { ...prev, cursor: res.cursor, statuses: res.items as SettingsResponse['statuses'] }
      : { ...prev, cursor: res.cursor, categories: res.items };
    queryClient.setQueryData(SETTINGS_KEY, next);
    adoptSettings(next);
  };

  /** 400 の errors[]（items[2].name など）を、行ごとの文言にする。行に結びつかないものは null を返す */
  const rowErrorsOf = (error: ApiError): Record<string, string> | null => {
    const out: Record<string, string> = {};
    for (const fe of error.errors) {
      const index = /^items(?:\[(\d+)\]|\.(\d+))/.exec(fe.field ?? '');
      const at = index ? Number(index[1] ?? index[2]) : null;
      const row = at !== null ? draft[at] : undefined;
      if (!row) continue;
      const text =
        fe.code === 'DUPLICATE'
          ? t[isStatus ? 'statuses' : 'categories'].duplicate
          : fe.code === 'INVALID_FORMAT'
            ? messages.common.invalidChars
            : fe.code === 'TOO_LONG'
              ? t[isStatus ? 'statuses' : 'categories'].long
              : fe.message;
      out[row.key] ??= text;
    }
    return Object.keys(out).length > 0 ? out : null;
  };

  const save = async () => {
    setConfirming(false);
    setBusy(true);
    setFormError(null);
    const items = draft.map((r) => {
      const baseItem = r.id === null ? undefined : base.find((x) => x.id === r.id);
      const row: Record<string, unknown> = { name: r.name.trim() };
      if (isStatus) row['isDone'] = r.isDone;
      if (r.id !== null) {
        row['id'] = r.id;
        row['version'] = baseItem?.version ?? 0;
      }
      return row;
    });
    try {
      const res = await apiFetch<BulkStatusesResponse | BulkCategoriesResponse>(cfg.path, {
        method: 'PUT',
        // baseCursor：読み込んだ時点の設定の変更番号。送らない行を他の人が変えていれば、サーバーが 409 にする
        body: { baseCursor, items },
      });
      applySaved(res);
      notifications.show({ message: c.saved, color: 'green' });
    } catch (e) {
      // 409・400 では何も反映されていない。下書きは残し、理由だけを出す
      if (!isApiError(e)) {
        setFormError(describeApiError(e));
      } else if (e.code === 'VERSION_CONFLICT') {
        setConflict(e);
      } else if ((e.status === 400 || e.code === 'DUPLICATE_VALUE') && rowErrorsOf(e)) {
        const rows = rowErrorsOf(e) ?? {};
        setRowServerErrors(rows);
        setSubmitted(true);
        setFormError({ message: c.nothingApplied });
        const first = draft.find((r) => rows[r.key]);
        if (first) window.setTimeout(() => document.getElementById(fieldId(first.key))?.focus(), 0);
      } else if (e.code === 'DUPLICATE_VALUE') {
        setFormError({
          message: `${t[isStatus ? 'statuses' : 'categories'].duplicate}${c.nothingApplied}`,
        });
      } else if (e.code === 'STATUS_DONE_REQUIRED') {
        setFormError({ message: `${t.statuses.doneRequired}${c.nothingApplied}` });
      } else if (e.code === 'STATUS_IN_USE') {
        setFormError({ message: `${t.statuses.inUseServer}${c.nothingApplied}` });
      } else if (e.code === 'CATEGORY_IN_USE') {
        setFormError({ message: `${t.categories.inUseServer}${c.nothingApplied}` });
      } else if (e.status === 400 && e.errors.some((x) => x.code === 'INVALID_FORMAT')) {
        setFormError({ message: `${messages.common.invalidChars}${c.nothingApplied}` });
      } else {
        const text = describeApiError(e);
        setFormError(
          e.status < 500 ? { ...text, message: `${text.message}${c.nothingApplied}` } : text,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = () => {
    if (busy) return;
    setSubmitted(true);
    setFormError(null);
    if (Object.keys(errors).length > 0) {
      const first = Object.keys(errors)[0];
      if (first) window.setTimeout(() => document.getElementById(fieldId(first))?.focus(), 0);
      return;
    }
    if (!dirty) return;
    if (isStatus) setConfirming(true);
    else void save();
  };

  const reloadLatest = async () => {
    setConflict(null);
    await adopt();
    setFormError(null);
  };

  // ［閉じる］：変えていない項目を最新に置き換え、変えた項目は残す。基準も最新にする（RV2-001）
  const keepInput = async () => {
    setConflict(null);
    try {
      const fetched = await fetchSettings(queryClient);
      const latest = pickItems(kind, fetched);
      setDeletedChanged(deletedButChanged(base, draft, latest).map((l) => l.name));
      setDraft((rows) => rebaseDraft(base, rows, latest));
      setBase(latest);
      setBaseCursor(fetched.cursor);
      setRowServerErrors({});
    } catch {
      setFormError({ message: c.reloadFailed });
    }
  };

  // ---- 表示 ----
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
    if (from !== null) move(from, index);
  };

  const heading = isStatus ? t.statuses.heading : t.categories.heading;
  const listLabel = isStatus ? t.statuses.listLabel : t.categories.listLabel;
  const atMax = draft.length >= cfg.maxCount;
  const atMin = draft.length <= cfg.minCount && cfg.minCount > 0;

  return (
    <div>
      <FormAlert tone="error" error={formError} />
      {deletedChanged.length > 0 ? (
        <Alert color="yellow" mb="sm" role="status" title={`⚠ ${c.deletedChangedTitle}`}>
          {deletedChanged.map((n) => (
            <Text size="sm" key={n}>
              <bdi>{c.deletedChanged(n)}</bdi>
            </Text>
          ))}
        </Alert>
      ) : null}
      <FormErrorSummary items={errorList} fieldId={fieldId} />
      <Group justify="space-between" align="flex-end">
        <Text fw={700}>{heading}</Text>
        {isStatus ? <Text fw={700}>{t.statuses.colorHeading}</Text> : null}
      </Group>
      {draft.length === 0 && !isStatus ? <Text mt="sm">{t.categories.empty}</Text> : null}
      <ul className="plain-list" aria-label={listLabel}>
        {draft.map((r, i) => {
          const err = shown(r.key);
          const inUse = r.id !== null && (r.count ?? 0) > 0;
          const reasonId = `${kind}-reason-${r.key}`;
          const reason = inUse
            ? isStatus
              ? t.statuses.inUse(r.count ?? 0)
              : t.categories.inUse(r.count ?? 0)
            : atMin
              ? t.statuses.minReason
              : null;
          const color = isStatus ? stateColor(i + 1, draft.length) : null;
          return (
            <li
              key={r.key}
              className={dragOver === i ? 'reorder-row drag-over' : 'reorder-row'}
              onDragOver={(e) => {
                if (dragFrom === null) return;
                e.preventDefault();
                setDragOver(i);
              }}
              onDrop={(e) => onDrop(e, i)}
            >
              <span
                className="drag-handle"
                draggable={!busy}
                role="img"
                aria-label={c.handle(r.name)}
                data-testid={`${kind}-handle-${i}`}
                onDragStart={(e) => onDragStart(e, i)}
                onDragEnd={() => {
                  setDragFrom(null);
                  setDragOver(null);
                }}
              >
                ⋮⋮
              </span>
              {isStatus ? <span aria-hidden="true">{`①②③④⑤⑥⑦⑧⑨⑩`[i]}</span> : null}
              <div className="grow">
                <TextInput
                  id={fieldId(r.key)}
                  aria-label={
                    isStatus ? t.statuses.nameLabel(i + 1) : t.categories.nameLabel(i + 1)
                  }
                  value={r.name}
                  error={err ? `${messages.auth.form.errorMark}${err}` : undefined}
                  onChange={(e) => update(r.key, { name: e.currentTarget.value })}
                  onBlur={() => setTouched((prev) => new Set(prev).add(r.key))}
                  autoComplete="off"
                />
                {reason ? (
                  <Text size="xs" id={reasonId}>
                    {reason}
                  </Text>
                ) : null}
              </div>
              {isStatus ? (
                <Checkbox
                  id={`${kind}-done-${i}`}
                  label={t.statuses.done}
                  aria-label={t.statuses.doneLabel(r.name)}
                  checked={r.isDone}
                  onChange={(e) => update(r.key, { isDone: e.currentTarget.checked })}
                />
              ) : null}
              {color ? (
                <span aria-label={t.statuses.colorLabel(i + 1)} role="img">
                  <span
                    className="color-swatch"
                    style={{ background: color.tag }}
                    aria-hidden="true"
                  />{' '}
                  <Text size="xs" component="span">
                    {color.name}
                  </Text>
                </span>
              ) : null}
              {r.count !== undefined ? (
                <Text size="sm" component="span">
                  {isStatus ? t.statuses.taskCount(r.count) : t.categories.projectCount(r.count)}
                </Text>
              ) : null}
              <Group gap="xs">
                <Button
                  size="compact-sm"
                  variant="default"
                  aria-label={c.upLabel(r.name)}
                  disabled={busy || i === 0}
                  onClick={() => move(i, i - 1)}
                >
                  {c.up}
                </Button>
                <Button
                  size="compact-sm"
                  variant="default"
                  aria-label={c.downLabel(r.name)}
                  disabled={busy || i === draft.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  {c.down}
                </Button>
                <Button
                  size="compact-sm"
                  variant="default"
                  aria-label={c.removeLabel(r.name)}
                  aria-describedby={reason ? reasonId : undefined}
                  disabled={busy || reason !== null}
                  onClick={() => removeRow(r.key)}
                >
                  {c.remove}
                </Button>
              </Group>
            </li>
          );
        })}
      </ul>

      <Group mt="md" gap="sm" align="center">
        <Button variant="default" disabled={busy || atMax} onClick={addRow}>
          {isStatus ? t.statuses.add : t.categories.add}
        </Button>
        {atMax ? <Text size="sm">{t.statuses.addMax}</Text> : null}
      </Group>
      {isStatus ? (
        <>
          <Text size="sm" mt="sm">
            {t.statuses.colorNote}
          </Text>
          <Text size="sm">{t.statuses.doneNote}</Text>
        </>
      ) : (
        <Text size="sm" mt="sm">
          {t.categories.csvNote}
        </Text>
      )}

      <Group mt="lg" gap="sm" align="center">
        <Button onClick={onSubmit} loading={busy} loaderProps={{ size: 'xs' }}>
          {busy ? c.saving : c.save}
        </Button>
        <Button variant="default" disabled={busy || !dirty} onClick={() => setConfirmRevert(true)}>
          {c.revert}
        </Button>
        {dirty ? (
          <Text size="sm" role="status">
            {c.unsaved}
          </Text>
        ) : null}
      </Group>

      <ConfirmDialog
        opened={confirming}
        title={t.statuses.confirmTitle}
        runLabel={t.statuses.confirmRun}
        busyLabel={t.statuses.confirmBusy}
        onRun={() => void save()}
        onCancel={() => setConfirming(false)}
      >
        <Text>{t.statuses.confirmBody(t.statuses.summary.join(summaryParts))}</Text>
      </ConfirmDialog>

      <ConfirmDialog
        opened={confirmRevert}
        title={messages.common.discard.title}
        runLabel={messages.common.discard.run}
        busyLabel={messages.common.discard.busy}
        cancelLabel={messages.common.discard.back}
        danger
        onRun={() => {
          setConfirmRevert(false);
          revert();
        }}
        onCancel={() => setConfirmRevert(false)}
      >
        <Text>{messages.common.discard.body}</Text>
      </ConfirmDialog>

      {conflict ? (
        <ConflictDialog
          conflict={conflict.conflict}
          what={c.conflictWhat}
          operation={c.conflictOp}
          keepHint
          onReload={() => void reloadLatest()}
          onClose={() => void keepInput()}
        />
      ) : null}
    </div>
  );
}
