import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/problem';
import { messages } from '../messages';
import { LoadErrorCard } from './LoadErrorCard';

function renderCard(error: unknown, onRetry = vi.fn()) {
  render(
    <MantineProvider env="test">
      <LoadErrorCard message="読み込めませんでした。" error={error} onRetry={onRetry} />
    </MantineProvider>,
  );
  return onRetry;
}

describe('LoadErrorCard', () => {
  it('呼び出し側の文言と［再読み込み］を出し、押すと再試行する', async () => {
    const onRetry = renderCard(
      new ApiError({ status: 500, code: 'INTERNAL_ERROR', title: 'x', requestId: 'req-1' }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('読み込めませんでした。');
    expect(screen.getByText('req-1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: messages.common.reload }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('回数制限（429）は「少し待ってから」の文言に置き換え、押し直せる', async () => {
    const onRetry = renderCard(
      new ApiError({ status: 429, code: 'RATE_LIMITED', title: 'x', retryAfterSeconds: 30 }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(messages.error.rateLimited);
    expect(screen.queryByText('読み込めませんでした。')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: messages.common.reload }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
