import { Button, Group, Skeleton, Text } from '@mantine/core';
import {
  useInfiniteQuery,
  type UseInfiniteQueryResult,
  type InfiniteData,
} from '@tanstack/react-query';
import { useState } from 'react';
import { LoadErrorCard } from '../../components/LoadErrorCard';
import { useIsPhone } from '../../hooks/useIsPhone';
import { formatDateTimeSeconds } from '../../lib/datetime';
import { messages } from '../../messages';
import { fetchTaskHistory, taskHistoryKey } from './api';
import type { HistoryEntry, HistoryPage } from './types';

const m = messages.history;
/** これより長い値は省略し、［全文］で開く（設計 7.9.5） */
const SHORT = 60;

export type TaskHistoryQuery = UseInfiniteQueryResult<InfiniteData<HistoryPage, number>>;

/** タスクの変更履歴（#39）。新しい順に50件ずつ読む。タブの件数とタブの中身で共有する */
export function useTaskHistory(taskId: string | undefined): TaskHistoryQuery {
  return useInfiniteQuery({
    queryKey: taskHistoryKey(taskId ?? ''),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => fetchTaskHistory(taskId ?? '', pageParam, signal),
    getNextPageParam: (last) =>
      last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined,
    enabled: taskId !== undefined,
    // 履歴は追記のみ。画面を開いたあとに増えたら、変更確認でそのタスクが変わった時点で取り直される
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** 履歴の件数（タブの見出し用）。読み込み前・失敗時は null */
export function historyTotal(query: TaskHistoryQuery): number | null {
  return query.data?.pages[0]?.total ?? null;
}

/** 値1つ。長ければ省略して［全文］で開く。メモなど長い値は呼び出し側が前後の全文を折りたたみで出す */
export function Value({ text, none }: { text: string | null; none: string }) {
  const [full, setFull] = useState(false);
  if (text === null || text === '') return <span>{none}</span>;
  const chars = [...text];
  const long = chars.length > SHORT;
  return (
    <span className="history-value">
      <bdi>{long && !full ? `${chars.slice(0, SHORT).join('')}…` : text}</bdi>
      {long ? (
        <Button
          variant="subtle"
          size="compact-xs"
          aria-expanded={full}
          onClick={() => setFull((v) => !v)}
        >
          {full ? m.hideFull : m.showFull}
        </Button>
      ) : null}
    </span>
  );
}

export const fieldLabel = (e: HistoryEntry): string =>
  e.field === null ? m.none : (m.field[e.field] ?? e.field);

export const opLabel = (e: HistoryEntry): string => m.operation[e.operation] ?? e.operation;

/** 前後の値（変更のときだけ。登録・削除・取り込みは「―」） */
export function Changes({ e }: { e: HistoryEntry }) {
  if (e.operation !== 'update') return null;
  if (e.field === 'memo') {
    return (
      <details>
        <summary>{m.memoBoth}</summary>
        <div className="history-memo">
          <p>
            <strong>{m.cols.before}</strong>
            <br />
            <span style={{ whiteSpace: 'pre-wrap' }}>
              <bdi>{e.oldValue ?? m.empty_value}</bdi>
            </span>
          </p>
          <p>
            <strong>{m.cols.after}</strong>
            <br />
            <span style={{ whiteSpace: 'pre-wrap' }}>
              <bdi>{e.newValue ?? m.empty_value}</bdi>
            </span>
          </p>
        </div>
      </details>
    );
  }
  return (
    <>
      <Value text={e.oldValue} none={m.empty_value} /> →{' '}
      <Value text={e.newValue} none={m.empty_value} />
    </>
  );
}

/**
 * 変更履歴タブの中身（設計 7.9.5。DES-016・REQ-045）。新しい順。PC は表、スマートフォンは1件ごとに
 * 「日時・操作者・操作」の見出しの下に「項目：前 → 後」を積む。利用者は編集・削除できない（表示のみ）。
 */
export function HistoryList({ query }: { query: TaskHistoryQuery }) {
  const phone = useIsPhone();
  const entries = (query.data?.pages ?? []).flatMap((p) => p.items);
  const total = historyTotal(query);

  if (query.isPending) {
    return (
      <div role="status" aria-busy="true" aria-label={m.loading}>
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} height={28} mb={4} />
        ))}
      </div>
    );
  }
  if (query.isError && entries.length === 0) {
    return (
      <LoadErrorCard
        message={m.loadFailed}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (entries.length === 0) {
    return (
      <Text role="status" size="sm">
        {m.empty}
      </Text>
    );
  }

  return (
    <div className="history">
      <Text fw={700} size="sm" mb="xs">
        {m.title}
      </Text>
      {phone ? (
        <ul className="plain-list history-cards" aria-label={m.tableLabel}>
          {entries.map((e) => (
            <li key={e.id} className="history-card">
              <Text size="sm" fw={700}>
                {formatDateTimeSeconds(e.occurredAt)} <bdi>{e.actor.displayName}</bdi> {opLabel(e)}
              </Text>
              {e.operation === 'update' ? (
                <Text size="sm">
                  {fieldLabel(e)}：<Changes e={e} />
                </Text>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <div className="history-scroll">
          <table className="task-table" aria-label={m.tableLabel}>
            <thead>
              <tr>
                <th scope="col">{m.cols.at}</th>
                <th scope="col">{m.cols.actor}</th>
                <th scope="col">{m.cols.operation}</th>
                <th scope="col">{m.cols.field}</th>
                <th scope="col">{m.cols.before}</th>
                <th scope="col">{m.cols.after}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td>{formatDateTimeSeconds(e.occurredAt)}</td>
                  <td>
                    <bdi>{e.actor.displayName}</bdi>
                  </td>
                  <td>{opLabel(e)}</td>
                  <td>{fieldLabel(e)}</td>
                  {e.operation !== 'update' ? (
                    <>
                      <td>{m.none}</td>
                      <td>{m.none}</td>
                    </>
                  ) : e.field === 'memo' ? (
                    // メモは差分ではなく前後の全文を折りたたみで（変更前・変更後の2列にまたがる）
                    <td colSpan={2}>
                      <Changes e={e} />
                    </td>
                  ) : (
                    <>
                      <td>
                        <Value text={e.oldValue} none={m.empty_value} />
                      </td>
                      <td>
                        <Value text={e.newValue} none={m.empty_value} />
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Group mt="sm" gap="sm" align="center">
        {total !== null ? <Text size="sm">{m.count(entries.length, total)}</Text> : null}
        {query.isFetchingNextPage ? <Text size="sm">{m.loadingMore}</Text> : null}
        {query.isFetchNextPageError ? (
          <>
            <Text size="sm" role="alert">
              {m.moreFailed}
            </Text>
            <Button size="compact-sm" variant="default" onClick={() => void query.fetchNextPage()}>
              {m.retry}
            </Button>
          </>
        ) : query.hasNextPage && !query.isFetchingNextPage ? (
          <Button size="compact-sm" variant="default" onClick={() => void query.fetchNextPage()}>
            {m.more}
          </Button>
        ) : null}
      </Group>
    </div>
  );
}
