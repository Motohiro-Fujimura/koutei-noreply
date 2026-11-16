import { Button, Checkbox, MultiSelect, NativeSelect, Popover, TextInput } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { messages } from '../../messages';
import { directoryQuery } from './api';
import {
  dueToParam,
  hasOwnFilters,
  isDateText,
  NONE,
  parseDue,
  rangeOrderError,
  type TaskFilters,
} from './filters';
import { useStatuses } from './parts';

const f = messages.tasks.filter;

/** 一覧・かんばん固有の絞り込みを URL の検索文字列に反映する */
export function applyFilterParams(
  params: URLSearchParams,
  patch: Partial<{
    plan: string[];
    actual: string[];
    status: string[];
    due: string | null;
  }>,
): URLSearchParams {
  const q = new URLSearchParams(params);
  const set = (key: string, value: string | null) => {
    if (value) q.set(key, value);
    else q.delete(key);
  };
  if ('plan' in patch) set('plan', patch.plan?.length ? patch.plan.join(',') : null);
  if ('actual' in patch) set('actual', patch.actual?.length ? patch.actual.join(',') : null);
  if ('status' in patch) set('status', patch.status?.length ? patch.status.join(',') : null);
  if ('due' in patch) set('due', patch.due ?? null);
  return q;
}

/** 解除：コンテキストバーの項目（project・archived・me）は除く（設計 7.6.4） */
export function clearOwnFilters(params: URLSearchParams): URLSearchParams {
  const q = new URLSearchParams(params);
  for (const k of ['plan', 'actual', 'status', 'due']) q.delete(k);
  return q;
}

/**
 * 絞り込み（設計 7.6.4・7.7.6）。予定担当者・実担当者・状態（一覧のみ）・期限。
 * 担当者は検索つきの複数選択で、先頭に「（未設定）」（値 `none`）。候補は名簿（#18）。
 */
export function FilterBar({
  filters,
  params,
  setParams,
  withStatus,
}: {
  filters: TaskFilters;
  params: URLSearchParams;
  setParams: (next: URLSearchParams) => void;
  withStatus: boolean;
}) {
  const directory = useQuery(directoryQuery);
  const { statuses } = useStatuses();
  const people = [
    { value: NONE, label: messages.tasks.assignee.unset },
    ...(directory.data?.items ?? []).map((u) => ({
      value: u.id,
      label: `${u.displayName}${u.isActive ? '' : messages.tasks.assignee.inactive}`,
    })),
  ];
  const dueValue =
    filters.due === null ? '' : typeof filters.due === 'string' ? filters.due : 'range';
  const range = typeof filters.due === 'object' && filters.due !== null ? filters.due : null;
  const orderError = rangeOrderError(filters.due);
  const set = (patch: Parameters<typeof applyFilterParams>[1]) =>
    setParams(applyFilterParams(params, patch));

  const setRange = (from: string, to: string) => {
    const text = `range:${isDateText(from) ? from : ''}..${isDateText(to) ? to : ''}`;
    set({ due: parseDue(text) ? text : null });
  };

  return (
    <div className="filter-box" role="group" aria-label={f.label}>
      <MultiSelect
        label={f.plan}
        data={people}
        value={filters.plan}
        placeholder={filters.plan.length === 0 ? f.all : undefined}
        searchable
        clearable
        nothingFoundMessage={f.noMatch}
        onChange={(v) => set({ plan: v })}
      />
      <MultiSelect
        label={f.actual}
        data={people}
        value={filters.actual}
        placeholder={filters.actual.length === 0 ? f.all : undefined}
        searchable
        clearable
        nothingFoundMessage={f.noMatch}
        onChange={(v) => set({ actual: v })}
      />
      {withStatus ? (
        <Popover position="bottom-start" withinPortal trapFocus>
          <Popover.Target>
            <Button variant="default" aria-haspopup="dialog">
              {f.status}：{filters.status.length === 0 ? f.all : f.countOf(filters.status.length)} ▼
            </Button>
          </Popover.Target>
          <Popover.Dropdown aria-label={f.status}>
            <Checkbox.Group value={filters.status} onChange={(v) => set({ status: v })}>
              <ul className="plain-list">
                {statuses.map((s) => (
                  <li key={s.id}>
                    <Checkbox value={s.id} label={`${s.isDone ? '✓ ' : ''}${s.name}`} />
                  </li>
                ))}
              </ul>
            </Checkbox.Group>
          </Popover.Dropdown>
        </Popover>
      ) : null}
      <NativeSelect
        label={f.due}
        data={[
          { value: '', label: f.all },
          { value: 'overdue', label: f.dueOptions.overdue },
          { value: 'soon', label: f.dueOptions.soon },
          { value: 'range', label: f.dueOptions.range },
        ]}
        value={dueValue}
        onChange={(e) => {
          const v = e.currentTarget.value;
          if (v === 'range') set({ due: 'range:..' });
          else set({ due: v || null });
        }}
      />
      {dueValue === 'range' ? (
        <>
          <TextInput
            type="date"
            label={f.from}
            value={range?.from ?? ''}
            onChange={(e) => setRange(e.currentTarget.value, range?.to ?? '')}
            error={orderError ? `${messages.auth.form.errorMark}${f.rangeOrder}` : undefined}
          />
          <TextInput
            type="date"
            label={f.to}
            value={range?.to ?? ''}
            onChange={(e) => setRange(range?.from ?? '', e.currentTarget.value)}
          />
        </>
      ) : null}
      <Button
        variant="default"
        onClick={() => setParams(clearOwnFilters(params))}
        disabled={!hasOwnFilters(filters) && dueToParam(filters.due) === null}
      >
        {f.clear}
      </Button>
    </div>
  );
}
