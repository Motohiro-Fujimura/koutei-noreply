import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { settingsQuery } from '../settings/api';
import { useStatuses } from './parts';

const st = (id: string, sortOrder: number) => ({ id, name: id, sortOrder, isDone: false });

function setup(ids: string[]) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const put = (list: string[]) =>
    client.setQueryData(settingsQuery.queryKey, {
      statuses: list.map((id, i) => st(id, i + 1)),
    });
  put(ids);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { ...renderHook(() => useStatuses(), { wrapper }), put };
}

describe('useStatuses（BUG-001 関連：参照の安定）', () => {
  it('再描画しても colorOf・statuses は同じ参照', () => {
    const { result, rerender } = setup(['a', 'b', 'c']);
    const first = result.current;
    rerender();
    rerender();
    expect(result.current.colorOf).toBe(first.colorOf);
    expect(result.current.statuses).toBe(first.statuses);
  });

  it('状態の一覧が変わると colorOf も変わり、色は新しい個数で決まる', async () => {
    const { result, put } = setup(['a', 'b', 'c']);
    const first = result.current.colorOf;
    const before = first('c').tag;
    act(() => {
      put(['a', 'b', 'c', 'd', 'e']);
    });
    await waitFor(() => expect(result.current.colorOf).not.toBe(first));
    expect(result.current.colorOf('c').tag).not.toBe(before);
  });

  it('知らない状態 ID は先頭の色', () => {
    const { result } = setup(['a', 'b']);
    expect(result.current.colorOf('zzz')).toEqual(result.current.colorOf('a'));
  });
});
