import { getDefaultZIndex, MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetActivity } from '../../api/activity';
import { AppModal } from '../../components/AppModal';
import { createQueryClient } from '../../api/queryClient';
import { Z_DIALOG, Z_FLOATING, Z_REAUTH_DIALOG, Z_SESSION_WARNING } from '../../lib/layers';
import { messages } from '../../messages';
import { dialogZIndex, topmostDialog } from '../../test/dialogStack';
import { makeSession, stubApi } from '../../test/helpers';
import { ReauthDialog } from './ReauthDialog';
import { SessionExpiryWarning } from './SessionExpiryWarning';

/**
 * BUG-009：ダイアログの重なり順。本番と同じく共有のポータルに入れる（MantineProvider の env を
 * 'test' にしない）。再認証のダイアログは、あとから開いた（DOM の後ろにある）ダイアログより前に、
 * ログイン期限の予告は再認証のダイアログより前に出る。
 */
const reauthTitle = messages.auth.reauth.title;

function Shell({ children }: { children: ReactNode }) {
  return (
    <MantineProvider>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/admin/users']}>{children}</MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>
  );
}

/** 画面の側のふつうのダイアログ（登録・確認など。z-index は既定） */
function PageDialog({ opened }: { opened: boolean }) {
  return (
    <AppModal opened={opened} onClose={() => undefined} title="ふつうのダイアログ" centered>
      <button type="button">ふつうのボタン</button>
    </AppModal>
  );
}

beforeEach(() => {
  resetActivity();
  stubApi({});
});
afterEach(() => vi.unstubAllGlobals());

describe('BUG-009 ダイアログの重なり順', () => {
  it('値の順：ふつうのダイアログ < 再認証 < ログイン期限の予告 < 浮動の部品（メニュー・通知）', () => {
    expect(Z_DIALOG).toBe(getDefaultZIndex('modal'));
    expect(Z_REAUTH_DIALOG).toBeGreaterThan(Z_DIALOG);
    expect(Z_SESSION_WARNING).toBeGreaterThan(Z_REAUTH_DIALOG);
    expect(Z_SESSION_WARNING).toBeLessThan(Z_FLOATING);
  });

  it('再認証のダイアログは、先に設置されていても、あとから開いたダイアログより前面に出る', async () => {
    // 再認証は画面を開いた時点で設置され（閉じた状態）、登録のダイアログはあとで開く（DOM の後ろに入る）
    const { rerender } = render(
      <Shell>
        <ReauthDialog opened={false} onSuccess={() => undefined} onCancel={() => undefined} />
        <PageDialog opened={false} />
      </Shell>,
    );
    rerender(
      <Shell>
        <ReauthDialog opened={false} onSuccess={() => undefined} onCancel={() => undefined} />
        <PageDialog opened />
      </Shell>,
    );
    const page = await screen.findByRole('dialog', { name: 'ふつうのダイアログ' });
    rerender(
      <Shell>
        <ReauthDialog opened onSuccess={() => undefined} onCancel={() => undefined} />
        <PageDialog opened />
      </Shell>,
    );
    const reauth = await screen.findByRole('alertdialog', { name: reauthTitle });
    // DOM では再認証が前にある（不具合の条件）
    expect(reauth.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dialogZIndex(reauth)).toBe(Z_REAUTH_DIALOG);
    expect(dialogZIndex(page)).toBe(Z_DIALOG);
    expect(topmostDialog()).toBe(reauth);
    await waitFor(() => expect(screen.getByLabelText('確認コード（必須）')).toHaveFocus());
  });

  it('ログイン期限の予告は、再認証のダイアログを含むどのダイアログより前面に出る', async () => {
    const session = makeSession('admin');
    // 無操作の期限まで4分（予告は5分前から出る）
    session.idleExpiresAt = new Date(Date.now() + 4 * 60_000).toISOString();
    render(
      <Shell>
        <SessionExpiryWarning session={session} />
        <PageDialog opened />
        <ReauthDialog opened onSuccess={() => undefined} onCancel={() => undefined} />
      </Shell>,
    );
    const warning = await screen.findByRole('alertdialog', {
      name: messages.auth.expiry.idleTitle,
    });
    await screen.findByRole('alertdialog', { name: reauthTitle });
    expect(dialogZIndex(warning)).toBe(Z_SESSION_WARNING);
    expect(topmostDialog()).toBe(warning);
  });
});
