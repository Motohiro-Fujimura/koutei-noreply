import { Button, Group, NativeSelect, Text } from '@mantine/core';
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { useMemo, useRef, useState } from 'react';
import { messages } from '../../messages';
import {
  arrangeErrors,
  fieldNames,
  reasonOf,
  shortenValue,
  type ErrorSort,
  type RowError,
} from './errors';

const m = messages.csvImport.errors;

const ROW_HEIGHT = 44;
/** 枠の高さが測れない環境（jsdom など）でも、描く行がなくならないようにする */
const FALLBACK_RECT = { width: 1024, height: 420 };

function ErrorTable({ rows }: { rows: RowError[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- 仮想スクロールの部品の既知の制約（メモ化しない）
  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => wrap.current,
    estimateSize: () => ROW_HEIGHT,
    measureElement: (el, entry) =>
      Math.round(entry?.borderBoxSize[0]?.blockSize ?? el.getBoundingClientRect().height) ||
      ROW_HEIGHT,
    overscan: 12,
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => cb(rect.height === 0 ? FALLBACK_RECT : rect)),
  });
  const items = virt.getVirtualItems();
  const before = items[0]?.start ?? 0;
  const after = virt.getTotalSize() - (items[items.length - 1]?.end ?? 0);

  return (
    // スクロールできる枠はキーボードで操作できるように焦点を受ける（WCAG 2.1.1）
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div ref={wrap} className="csv-error-wrap" tabIndex={0} aria-label={m.tableLabel} role="region">
      <table className="csv-error-table" aria-label={m.tableLabel} aria-rowcount={rows.length + 1}>
        <thead>
          <tr>
            <th scope="col">{m.cols.row}</th>
            <th scope="col">{m.cols.no}</th>
            <th scope="col">{m.cols.field}</th>
            <th scope="col">{m.cols.value}</th>
            <th scope="col">{m.cols.reason}</th>
          </tr>
        </thead>
        <tbody>
          {before > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={5} style={{ height: before, padding: 0, border: 0 }} />
            </tr>
          ) : null}
          {items.map((vi) => {
            const e = rows[vi.index];
            if (!e) return null;
            const value = e.value ?? '';
            return (
              <tr
                key={vi.index}
                ref={virt.measureElement}
                data-index={vi.index}
                aria-rowindex={vi.index + 2}
              >
                <td className="num">{e.row}</td>
                <td className="num">
                  {e.no === null || e.no === undefined || e.no === '' ? m.noValue : e.no}
                </td>
                <td>
                  <bdi>{e.field ?? m.noValue}</bdi>
                </td>
                <td>
                  {value === '' ? (
                    m.noValue
                  ) : (
                    <bdi title={value}>
                      <code>{shortenValue(value)}</code>
                    </bdi>
                  )}
                </td>
                <td>
                  <bdi>{reasonOf(e)}</bdi>
                  {e.hint ? (
                    <>
                      {' '}
                      <bdi>{e.hint}</bdi>
                    </>
                  ) : null}
                </td>
              </tr>
            );
          })}
          {after > 0 ? (
            <tr aria-hidden="true">
              <td colSpan={5} style={{ height: after, padding: 0, border: 0 }} />
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/**
 * ② 検査結果（エラーがあるとき。設計 7.13.3・DES-123）。全件を一覧に出す（REQ-049。仮想スクロール）。
 * 並べ替え（行番号・項目）、項目の絞り込み、件数の表示。見出しは role="alert"。
 */
export function ErrorsStep({
  rows,
  total = rows.length,
  truncated = false,
  fileLevel,
  onReselect,
}: {
  rows: RowError[];
  /** 行エラーの総数（サーバーが一部だけを返したとき、rows.length より多い） */
  total?: number;
  /** 総数のうち先頭の一部だけを表示しているか */
  truncated?: boolean;
  /** 行に結びつかないファイル全体の誤り（あれば一覧の上に出す） */
  fileLevel: RowError[];
  onReselect: () => void;
}) {
  const [field, setField] = useState<string | null>(null);
  const [sort, setSort] = useState<ErrorSort>('row');
  const fields = useMemo(() => fieldNames(rows), [rows]);
  const shown = useMemo(() => arrangeErrors(rows, field, sort), [rows, field, sort]);

  return (
    <section aria-labelledby="csv-errors-heading">
      <h2 id="csv-errors-heading" className="step-heading">
        {m.heading}
      </h2>
      <div role="alert" className="csv-errors-summary">
        <Text fw={700}>
          <span aria-hidden="true">✖ </span>
          {m.summary(total, truncated ? rows.length : undefined)}
        </Text>
        {truncated ? <Text>{m.truncatedHint}</Text> : null}
        {fileLevel.length > 0 ? (
          <ul className="plain-list">
            {fileLevel.map((e, i) => (
              <li key={i}>
                <bdi>{e.message}</bdi>
                {e.hint ? <bdi> {e.hint}</bdi> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <Group mt="sm" mb="sm" gap="md" align="flex-end">
        <NativeSelect
          label={m.filterLabel}
          value={field ?? ''}
          data={[{ value: '', label: m.filterAll }, ...fields.map((f) => ({ value: f, label: f }))]}
          onChange={(e) => setField(e.currentTarget.value === '' ? null : e.currentTarget.value)}
        />
        <NativeSelect
          label={m.sortLabel}
          value={sort}
          data={[
            { value: 'row', label: m.sortRow },
            { value: 'field', label: m.sortField },
          ]}
          onChange={(e) => setSort(e.currentTarget.value === 'field' ? 'field' : 'row')}
        />
        <Text role="status" aria-live="polite">
          {m.count(shown.length, rows.length)}
          {truncated ? m.countOfTotal(total) : ''}
        </Text>
      </Group>

      <ErrorTable rows={shown} />

      <Button mt="md" variant="default" onClick={onReselect}>
        {m.reselect}
      </Button>
    </section>
  );
}
