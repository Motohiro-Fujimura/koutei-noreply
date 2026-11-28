import { Button, Group, Text, Textarea, TextInput } from '@mantine/core';
import { AppModal } from '../../components/AppModal';
import { notifications } from '@mantine/notifications';
import { useState, type FormEvent } from 'react';
import { apiFetch, apiPath } from '../../api/client';
import { isApiError, type ApiError } from '../../api/problem';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ConflictDialog } from '../../components/ConflictDialog';
import { FormAlert } from '../../components/FormAlert';
import { FormErrorSummary } from '../../components/FormErrorSummary';
import { OthersChangedNote } from '../../components/OthersChangedNote';
import { noticeText, NoticeFrame, NoticeLine } from '../../components/NoticeBanner';
import { useDiscardClose } from '../../hooks/useDiscardGuard';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { useValidatedForm, type FieldErrors } from '../../lib/form';
import { isLocalBefore, isoToLocal, localToIso, maintenanceWarnings } from '../../lib/noticeTime';
import { messages } from '../../messages';
import { MAX_LENGTH, type Notice, type NoticeWarning } from '../../shared';

const m = messages.notices;
const d = m.dialog;
const e = m.error;

type Field = 'body' | 'displayFrom' | 'displayUntil' | 'maintenanceStart' | 'maintenanceEnd';
const FIELDS: readonly Field[] = [
  'body',
  'displayFrom',
  'displayUntil',
  'maintenanceStart',
  'maintenanceEnd',
];

function valuesOf(n: Notice | undefined): Record<Field, string> {
  return {
    body: n?.body ?? '',
    displayFrom: n ? isoToLocal(n.displayFrom) : '',
    displayUntil: n ? isoToLocal(n.displayUntil) : '',
    maintenanceStart: n?.maintenanceStart ? isoToLocal(n.maintenanceStart) : '',
    maintenanceEnd: n?.maintenanceEnd ? isoToLocal(n.maintenanceEnd) : '',
  };
}

function validate(v: Record<Field, string>): FieldErrors<Field> {
  const errors: FieldErrors<Field> = {};
  const body = v.body.trim();
  if (body === '') errors.body = e.bodyRequired;
  else if ([...body].length > MAX_LENGTH.noticeBody) errors.body = e.bodyLong;
  if (v.displayFrom === '') errors.displayFrom = e.fromRequired;
  else if (!localToIso(v.displayFrom)) errors.displayFrom = e.dateInvalid;
  if (v.displayUntil === '') errors.displayUntil = e.untilRequired;
  else if (!localToIso(v.displayUntil)) errors.displayUntil = e.dateInvalid;
  else if (!errors.displayFrom && !isLocalBefore(v.displayFrom, v.displayUntil)) {
    errors.displayUntil = e.untilOrder;
  }
  const hasStart = v.maintenanceStart !== '';
  const hasEnd = v.maintenanceEnd !== '';
  if (hasStart !== hasEnd) {
    errors[hasStart ? 'maintenanceEnd' : 'maintenanceStart'] = e.maintenanceBoth;
  } else if (hasStart && hasEnd) {
    if (!localToIso(v.maintenanceStart)) errors.maintenanceStart = e.dateInvalid;
    else if (!localToIso(v.maintenanceEnd)) errors.maintenanceEnd = e.dateInvalid;
    else if (!isLocalBefore(v.maintenanceStart, v.maintenanceEnd)) {
      errors.maintenanceEnd = e.maintenanceOrder;
    }
  }
  return errors;
}

/**
 * お知らせの登録・編集のダイアログ（設計 7.16）。
 * 停止予定の警告（3日未満・保守時間帯の外）は登録を止めず、確認のダイアログで「このまま登録する／戻る」を選ばせる。
 * 入力中の本文と停止予定は、実際の帯と同じ見た目で下にプレビューする。
 * 編集の保存は、変えた項目だけを送る。版の競合は、このダイアログの上に競合のダイアログを出し、
 * ［閉じる］では変えていない項目を最新に置き換えて、変えた項目を残す（RV2-001・RV2-008(b)）。
 */
export function NoticeFormDialog({
  notice,
  onClose,
  onDone,
  onRefetch,
  onReload,
}: {
  /** 編集のときの対象（最新の版番号を持つもの）。登録は undefined */
  notice?: Notice | undefined;
  onClose: () => void;
  onDone: () => void;
  /** 最新のお知らせを取り直して返す（ない＝削除された・一覧にない場合は undefined） */
  onRefetch: () => Promise<Notice | undefined>;
  /** 競合の［最新を読み込む］：このダイアログを閉じて、一覧を最新にする */
  onReload: () => void;
}) {
  const isEdit = notice !== undefined;
  const form = useValidatedForm<Field>(valuesOf(notice), validate, 'notice');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ErrorText | null>(null);
  const [warning, setWarning] = useState<string[] | null>(null);
  const [conflict, setConflict] = useState<ApiError | null>(null);
  const { requestClose, discardDialog } = useDiscardClose(form.dirty, onClose);

  const v = form.values;
  const previewStart =
    v.maintenanceStart && v.maintenanceEnd ? localToIso(v.maintenanceStart) : null;
  const previewEnd = v.maintenanceStart && v.maintenanceEnd ? localToIso(v.maintenanceEnd) : null;
  const previewText = noticeText({
    body: v.body.trim(),
    maintenanceStart: previewStart,
    maintenanceEnd: previewEnd,
  });

  const note = (k: Field) => {
    const latest = form.othersChanged[k];
    return latest === undefined ? null : <OthersChangedNote latest={latest.replace('T', ' ')} />;
  };

  const counter = () => {
    const n = [...v.body].length;
    return n > MAX_LENGTH.noticeBody
      ? messages.common.charsOver(n - MAX_LENGTH.noticeBody)
      : messages.common.charsLeft(MAX_LENGTH.noticeBody - n);
  };

  const handleError = (error: unknown) => {
    if (isApiError(error) && error.code === 'VERSION_CONFLICT') {
      setConflict(error);
      return;
    }
    if (isApiError(error) && error.code === 'VALIDATION_FAILED') {
      const fieldErrors: FieldErrors<Field> = {};
      const others: string[] = [];
      for (const fe of error.errors) {
        const field = FIELDS.find((k) => k === fe.field);
        const text =
          fe.code === 'INVALID_FORMAT'
            ? messages.common.invalidChars
            : fe.code === 'DATETIME_ORDER'
              ? field === 'maintenanceEnd'
                ? e.maintenanceOrder
                : e.datetimeOrder
              : fe.message;
        if (field) fieldErrors[field] ??= text;
        else others.push(text);
      }
      form.setServerErrors(fieldErrors);
      if (others.length > 0) setFormError({ message: others.join(' ') });
      const first = FIELDS.find((k) => fieldErrors[k]);
      if (first) form.focusField(first);
      return;
    }
    setFormError(describeApiError(error));
  };

  const send = async (confirmedWarnings: boolean) => {
    setWarning(null);
    setBusy(true);
    setFormError(null);
    const maintenance =
      v.maintenanceStart && v.maintenanceEnd
        ? { start: localToIso(v.maintenanceStart), end: localToIso(v.maintenanceEnd) }
        : { start: null, end: null };
    try {
      let result: { notice: Notice; warnings?: NoticeWarning[] };
      if (notice) {
        // 編集：変えた項目だけを送る（他の人が変えた項目を上書きしない。秒を含む期間も、変えなければそのまま）
        const changed = new Set<Field>(form.changed);
        const patch: Record<string, unknown> = { version: notice.version };
        if (changed.has('body')) patch['body'] = v.body.trim();
        if (changed.has('displayFrom')) patch['displayFrom'] = localToIso(v.displayFrom);
        if (changed.has('displayUntil')) patch['displayUntil'] = localToIso(v.displayUntil);
        if (changed.has('maintenanceStart') || changed.has('maintenanceEnd')) {
          patch['maintenanceStart'] = maintenance.start;
          patch['maintenanceEnd'] = maintenance.end;
        }
        result = await apiFetch(apiPath`/notices/${notice.id}`, { method: 'PATCH', body: patch });
      } else {
        const body: Record<string, unknown> = {
          body: v.body.trim(),
          displayFrom: localToIso(v.displayFrom),
          displayUntil: localToIso(v.displayUntil),
        };
        if (maintenance.start !== null) {
          body['maintenanceStart'] = maintenance.start;
          body['maintenanceEnd'] = maintenance.end;
        }
        result = await apiFetch('/notices', { method: 'POST', body });
      }
      const extra = result.warnings ?? [];
      if (extra.length > 0 && !confirmedWarnings) {
        notifications.show({
          message: m.warn.serverWarn(extra.map((w) => w.message).join(' ')),
          color: 'yellow',
        });
      } else {
        notifications.show({ message: isEdit ? m.saved : m.created, color: 'green' });
      }
      onDone();
    } catch (error) {
      setBusy(false);
      handleError(error);
    }
  };

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!form.validateAll()) return;
    if (isEdit && !form.dirty) {
      setFormError({ message: messages.projects.detail.form.noChange });
      return;
    }
    // 警告は、停止予定を登録・変更するときだけ（サーバーも変えたときだけ返す）
    const maintenanceTouched =
      !isEdit ||
      form.changed.includes('maintenanceStart') ||
      form.changed.includes('maintenanceEnd');
    if (maintenanceTouched && v.maintenanceStart && v.maintenanceEnd) {
      const w = maintenanceWarnings(v.maintenanceStart, v.maintenanceEnd);
      const texts = [...(w.short ? [m.warn.short] : []), ...(w.outside ? [m.warn.outside] : [])];
      if (texts.length > 0) {
        setWarning(texts);
        return;
      }
    }
    void send(false);
  };

  return (
    <>
      <AppModal
        opened
        onClose={busy ? () => undefined : requestClose}
        title={isEdit ? d.editTitle : d.createTitle}
        closeOnClickOutside={false}
        withCloseButton={false}
        size="lg"
        centered
      >
        <Text size="sm" fw={700} mb="sm" role="note">
          {d.publicNotice}
        </Text>
        <FormAlert tone="error" error={formError} />
        <FormErrorSummary items={form.errorList} fieldId={form.fieldId} />
        <form onSubmit={submit} noValidate>
          <Textarea
            {...form.fieldProps('body')}
            label={`${d.body}${messages.common.requiredMark}`}
            description={counter()}
            autosize
            minRows={3}
            aria-required
            data-autofocus
            mb={form.othersChanged.body === undefined ? 'sm' : 0}
          />
          {note('body')}
          <Group align="flex-start" gap="md" mb="sm">
            <TextInput
              {...form.fieldProps('displayFrom')}
              type="datetime-local"
              label={`${d.displayFrom}${messages.common.requiredMark}`}
              aria-required
            />
            <TextInput
              {...form.fieldProps('displayUntil')}
              type="datetime-local"
              label={`${d.displayUntil}${messages.common.requiredMark}`}
              aria-required
            />
          </Group>
          {note('displayFrom')}
          {note('displayUntil')}
          <Text size="sm" mb="xs">
            {d.maintenanceHint}
          </Text>
          <Group align="flex-start" gap="md" mb="md">
            <TextInput
              {...form.fieldProps('maintenanceStart')}
              type="datetime-local"
              label={d.maintenanceStart}
            />
            <TextInput
              {...form.fieldProps('maintenanceEnd')}
              type="datetime-local"
              label={d.maintenanceEnd}
            />
          </Group>
          {note('maintenanceStart')}
          {note('maintenanceEnd')}

          <Text fw={700} size="sm">
            {d.preview}
          </Text>
          <div className="notice-preview">
            <NoticeFrame label={d.preview}>
              {v.body.trim() === '' ? (
                <Text size="sm">{d.previewEmpty}</Text>
              ) : (
                <NoticeLine text={previewText} />
              )}
            </NoticeFrame>
          </div>

          <Group justify="flex-end" mt="lg" gap="sm">
            <Button type="button" variant="default" onClick={requestClose} disabled={busy}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
              {busy ? (isEdit ? d.busyEdit : d.busyCreate) : isEdit ? d.submitEdit : d.submitCreate}
            </Button>
          </Group>
        </form>
      </AppModal>
      <ConfirmDialog
        opened={warning !== null}
        title={m.warn.title}
        runLabel={isEdit ? m.warn.runEdit : m.warn.run}
        busyLabel={m.warn.busy}
        cancelLabel={m.warn.back}
        onRun={() => void send(true)}
        onCancel={() => setWarning(null)}
      >
        {(warning ?? []).map((text) => (
          <Text key={text} mb="xs">
            {text}
          </Text>
        ))}
      </ConfirmDialog>
      {conflict ? (
        <ConflictDialog
          conflict={conflict.conflict}
          what={m.conflictWhat}
          operation={m.conflictOp}
          keepHint
          onReload={() => {
            setConflict(null);
            onReload();
          }}
          onClose={() => {
            setConflict(null);
            void onRefetch().then((latest) => {
              if (latest) form.rebase(valuesOf(latest));
              else onReload(); // 削除された：戻る先がない
            });
          }}
        />
      ) : null}
      {discardDialog}
    </>
  );
}
