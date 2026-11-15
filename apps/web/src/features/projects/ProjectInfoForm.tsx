import { Anchor, Button, Group, NativeSelect, Text, Textarea, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { apiFetch, apiPath } from '../../api/client';
import { isApiError, type ApiError } from '../../api/problem';
import { ConflictDialog } from '../../components/ConflictDialog';
import { FormAlert } from '../../components/FormAlert';
import { FormErrorSummary } from '../../components/FormErrorSummary';
import { OthersChangedNote } from '../../components/OthersChangedNote';
import { useDiscardClose, useUnsavedGuard } from '../../hooks/useDiscardGuard';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { useValidatedForm, type FieldErrors } from '../../lib/form';
import { messages } from '../../messages';
import { MAX_LENGTH, type CategoryRef, type Project } from '../../shared';

const m = messages.projects.detail;

type Field = 'name' | 'categoryId' | 'description' | 'startDate' | 'endDate';

export const projectKey = (id: string) => ['project', id] as const;

function valuesOf(p: Project | undefined): Record<Field, string> {
  return {
    name: p?.name ?? '',
    categoryId: p?.category.id ?? '',
    description: p?.description ?? '',
    startDate: p?.startDate ?? '',
    endDate: p?.endDate ?? '',
  };
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validate(v: Record<Field, string>): FieldErrors<Field> {
  const errors: FieldErrors<Field> = {};
  const name = v.name.trim();
  if (name === '') errors.name = m.error.nameRequired;
  else if ([...name].length > MAX_LENGTH.projectName) {
    errors.name = m.error.nameLong([...name].length);
  }
  if (v.categoryId === '') errors.categoryId = m.error.categoryRequired;
  if ([...v.description].length > MAX_LENGTH.description) {
    errors.description = m.error.descriptionLong;
  }
  for (const k of ['startDate', 'endDate'] as const) {
    if (v[k] !== '' && !DATE_PATTERN.test(v[k])) errors[k] = m.error.dateInvalid;
  }
  if (!errors.startDate && !errors.endDate && v.startDate && v.endDate && v.startDate > v.endDate) {
    errors.endDate = m.error.dateOrder;
  }
  return errors;
}

function bodyOf(v: Record<Field, string>) {
  return {
    name: v.name.trim(),
    categoryId: v.categoryId,
    description: v.description.trim() === '' ? null : v.description,
    startDate: v.startDate === '' ? null : v.startDate,
    endDate: v.endDate === '' ? null : v.endDate,
  };
}

/** 編集の PATCH：利用者が変えた項目だけを送る（他の人が変えた項目を上書きしない。RV2-001） */
function patchOf(v: Record<Field, string>, changed: readonly Field[]) {
  const all = bodyOf(v);
  return Object.fromEntries(changed.map((k) => [k, all[k]]));
}

/**
 * SCR-11 の基本情報（作成・編集）。保存は版番号つき（7.9.6 と同様）。409 は競合のダイアログ（5.4）：
 * ［最新を読み込む］で最新の値に置き換える。［閉じる］は、変えていない項目を最新の値に置き換えて、
 * 変えた項目だけ入力を残す（基準も最新にする）。保存は変えた項目だけを最新の版番号で送る（RV2-001）。
 */
export function ProjectInfoForm({
  project,
  categories,
  readOnly,
  isAdmin,
  onRefetch,
}: {
  /** 作成のときは undefined */
  project?: Project | undefined;
  categories: CategoryRef[];
  readOnly: boolean;
  isAdmin: boolean;
  /** 最新のプロジェクトを取り直して返す（競合・アーカイブ中の検出のとき） */
  onRefetch: () => Promise<Project | undefined>;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isNew = project === undefined;
  const form = useValidatedForm<Field>(valuesOf(project), validate, 'project');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ErrorText | null>(null);
  const [conflict, setConflict] = useState<ApiError | null>(null);

  const guard = useUnsavedGuard(form.dirty);
  const { requestClose, discardDialog } = useDiscardClose(form.dirty, () => {
    if (isNew) {
      guard.bypass();
      void navigate('/projects');
    } else {
      form.reset(valuesOf(project));
      setFormError(null);
    }
  });

  // 選択肢：設定の区分。いまの区分が一覧にないときも選べるようにする
  const options = [...categories];
  if (project && !options.some((c) => c.id === project.category.id))
    options.unshift(project.category);

  const handleError = (error: unknown) => {
    if (!isApiError(error)) {
      setFormError(describeApiError(error));
      return;
    }
    if (error.code === 'VERSION_CONFLICT') {
      setConflict(error);
      return;
    }
    if (error.code === 'PROJECT_ARCHIVED') {
      setFormError({ message: messages.common.archived.body });
      void onRefetch();
      return;
    }
    if (error.code === 'DUPLICATE_VALUE' || error.code === 'VALIDATION_FAILED') {
      const fieldErrors: FieldErrors<Field> = {};
      const others: string[] = [];
      for (const fe of error.errors) {
        const field = (['name', 'categoryId', 'description', 'startDate', 'endDate'] as const).find(
          (k) => k === fe.field,
        );
        let text: string | undefined;
        if (fe.code === 'INVALID_FORMAT') text = messages.common.invalidChars;
        else if (fe.code === 'DUPLICATE' || error.code === 'DUPLICATE_VALUE')
          text = m.error.nameDuplicate;
        else if (fe.code === 'DATE_ORDER') text = m.error.dateOrder;
        else if (fe.code === 'INVALID_REFERENCE') text = m.error.categoryInvalid;
        else if (field === 'name') text = m.error.nameLong([...form.values.name.trim()].length);
        else if (field === 'description') text = m.error.descriptionLong;
        const target: Field | undefined =
          fe.code === 'DATE_ORDER'
            ? (field ?? 'endDate')
            : fe.code === 'DUPLICATE'
              ? 'name'
              : field;
        const message = text ?? fe.message;
        if (target) fieldErrors[target] ??= message;
        else others.push(message);
      }
      if (error.code === 'DUPLICATE_VALUE' && error.errors.length === 0) {
        fieldErrors.name = m.error.nameDuplicate;
      }
      form.setServerErrors(fieldErrors);
      if (others.length > 0) setFormError({ message: others.join(' ') });
      const first = (['name', 'categoryId', 'description', 'startDate', 'endDate'] as const).find(
        (k) => fieldErrors[k],
      );
      if (first) form.focusField(first);
      return;
    }
    setFormError(describeApiError(error));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || readOnly) return;
    setFormError(null);
    if (!form.validateAll()) return;
    if (project && !form.dirty) {
      setFormError({ message: m.form.noChange });
      return;
    }
    setBusy(true);
    try {
      if (project) {
        const saved = await apiFetch<Project>(apiPath`/projects/${project.id}`, {
          method: 'PATCH',
          body: { version: project.version, ...patchOf(form.values, form.changed) },
        });
        queryClient.setQueryData(projectKey(saved.id), saved);
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        form.reset(valuesOf(saved));
        notifications.show({ message: m.form.saved, color: 'green' });
      } else {
        const created = await apiFetch<Project>('/projects', {
          method: 'POST',
          body: bodyOf(form.values),
        });
        queryClient.setQueryData(projectKey(created.id), created);
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
        guard.bypass();
        notifications.show({ message: m.form.created, color: 'green' });
        void navigate(`/projects/${created.id}`, { replace: true });
      }
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(false);
    }
  };

  const reloadLatest = async () => {
    setConflict(null);
    const latest = await onRefetch();
    if (latest) form.reset(valuesOf(latest));
  };

  const keepInput = async () => {
    setConflict(null);
    // 変えた項目だけ入力を残し、変えていない項目と版番号・基準を最新にする（他の人の変更を上書きしない）
    const latest = await onRefetch();
    if (latest) form.rebase(valuesOf(latest));
  };

  /** 他の人も変えた項目の注意（［閉じる］のあと） */
  const note = (k: Field) => {
    const latest = form.othersChanged[k];
    if (latest === undefined) return null;
    const text =
      k === 'categoryId' ? (options.find((c) => c.id === latest)?.name ?? latest) : latest;
    return <OthersChangedNote latest={text} />;
  };

  const counter = (value: string, max: number) => {
    const n = [...value].length;
    return n > max ? messages.common.charsOver(n - max) : messages.common.charsLeft(max - n);
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label={m.sections.info}>
      <FormAlert tone="error" error={formError} />
      <FormErrorSummary items={form.errorList} fieldId={form.fieldId} />
      <TextInput
        {...form.fieldProps('name')}
        label={`${m.form.name}${messages.common.requiredMark}`}
        description={counter(form.values.name, MAX_LENGTH.projectName)}
        readOnly={readOnly}
        autoComplete="off"
        aria-required
        mb={form.othersChanged.name === undefined ? 'sm' : 0}
      />
      {note('name')}
      <NativeSelect
        {...form.fieldProps('categoryId')}
        label={`${m.form.category}${messages.common.requiredMark}`}
        aria-required
        disabled={readOnly}
        data={[
          { value: '', label: m.form.selectCategory },
          ...options.map((c) => ({ value: c.id, label: c.name })),
        ]}
        mb={form.othersChanged.categoryId === undefined ? 'sm' : 0}
      />
      {note('categoryId')}
      {options.length === 0 ? (
        <Text size="sm" mb="sm" role="status">
          {m.form.noCategories}{' '}
          {isAdmin ? (
            <Anchor component={Link} to="/admin/settings">
              {m.form.toSettings}
            </Anchor>
          ) : null}
        </Text>
      ) : null}
      <Textarea
        {...form.fieldProps('description')}
        label={m.form.description}
        description={counter(form.values.description, MAX_LENGTH.description)}
        readOnly={readOnly}
        autosize
        minRows={3}
        mb={form.othersChanged.description === undefined ? 'sm' : 0}
      />
      {note('description')}
      <Group align="flex-start" gap="md" mb="sm">
        <TextInput
          {...form.fieldProps('startDate')}
          type="date"
          label={m.form.startDate}
          readOnly={readOnly}
        />
        <TextInput
          {...form.fieldProps('endDate')}
          type="date"
          label={m.form.endDate}
          readOnly={readOnly}
        />
      </Group>
      {note('startDate')}
      {note('endDate')}
      {readOnly ? null : (
        <Group gap="sm" mt="md">
          <Button type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
            {busy
              ? isNew
                ? m.form.creating
                : m.form.saving
              : isNew
                ? m.form.saveCreate
                : m.form.save}
          </Button>
          <Button type="button" variant="default" onClick={requestClose} disabled={busy}>
            {m.form.cancel}
          </Button>
        </Group>
      )}
      {conflict ? (
        <ConflictDialog
          conflict={conflict.conflict}
          what={m.conflictWhat}
          operation={m.saveOp}
          keepHint
          onReload={() => void reloadLatest()}
          onClose={() => void keepInput()}
        />
      ) : null}
      {discardDialog}
      {guard.dialog}
    </form>
  );
}
