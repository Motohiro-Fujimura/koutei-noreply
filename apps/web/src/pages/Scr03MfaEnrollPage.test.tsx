import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import { makeSession, problemResponse, renderApp, setPhone, stubApi, enter } from '../test/helpers';

const m = messages.auth.mfaEnroll;
const restricted = () => makeSession('admin', 'mfa_enrollment_required');
const enrollment = {
  otpauthUri:
    'otpauth://totp/%E5%B7%A5%E7%A8%8B:admin01?secret=ABCDEFGHIJKLMNOP&issuer=%E5%B7%A5%E7%A8%8B&algorithm=SHA1&digits=6&period=30',
  secret: 'ABCDEFGHIJKLMNOP',
  issuer: '工程管理システム',
  accountName: 'admin01',
};

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

async function enterCode(code = 'abcd-efgh-jklm-npqr') {
  const user = userEvent.setup();
  await enter(user, await screen.findByLabelText('登録コード（必須）'), code);
  await user.click(screen.getByRole('button', { name: m.next }));
  return user;
}

describe('SCR-03 多要素認証の登録', () => {
  it('手順0：登録コードの欄と注意書き。ログアウトだけ使える', async () => {
    stubApi({ 'GET /auth/session': restricted });
    renderApp('/mfa/enroll');
    expect(await screen.findByRole('heading', { level: 1, name: m.title })).toBeInTheDocument();
    expect(screen.getByText(m.enrollmentCodeNote)).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.user.logout })).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument(); // コードを入れるまで QR は出さない
  });

  it('空・桁違いの登録コードは送らず誤りを示す', async () => {
    const api = stubApi({ 'GET /auth/session': restricted });
    renderApp('/mfa/enroll');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: m.next }));
    expect(await screen.findAllByText(new RegExp(m.codeRequired))).not.toHaveLength(0);
    await enter(user, screen.getByLabelText('登録コード（必須）'), 'ABCD-1234');
    expect((await screen.findAllByText(new RegExp(m.codeFormat))).length).toBeGreaterThan(0);
    expect(api.calls('POST', '/auth/mfa/enroll')).toHaveLength(0);
  });

  it('登録コードが正しい：ハイフン・大文字小文字を直して送り、QR・キー・確認コード欄を出す', async () => {
    const api = stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () => enrollment,
    });
    renderApp('/mfa/enroll');
    await enterCode();
    expect(api.calls('POST', '/auth/mfa/enroll')[0]?.body).toEqual({
      enrollmentCode: 'ABCDEFGHJKLMNPQR',
    });
    const qr = await screen.findByRole('img', { name: m.qrAlt });
    expect(qr.tagName.toLowerCase()).toBe('svg');
    expect(screen.getByTestId('secret-key')).toHaveTextContent('ABCD EFGH IJKL MNOP');
    expect(screen.getByRole('button', { name: m.copyKey })).toBeInTheDocument();
    expect(screen.getByLabelText('確認コード（必須）')).toBeInTheDocument();
    // 登録コードは画面に残さない
    expect(screen.queryByLabelText('登録コード（必須）')).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('ABCDEFGHJKLMNPQR');
  });

  it('運用 CLI が出す26文字（ハイフン付き32文字）の登録コードで登録を始められる（RV7-014）', async () => {
    const api = stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () => enrollment,
    });
    renderApp('/mfa/enroll');
    await enterCode('abcd-efgh-jklm-npqr-stuv-wxyz-23');
    expect(api.calls('POST', '/auth/mfa/enroll')[0]?.body).toEqual({
      enrollmentCode: 'ABCDEFGHJKLMNPQRSTUVWXYZ23',
    });
    expect(await screen.findByRole('img', { name: m.qrAlt })).toBeInTheDocument();
    expect(screen.getByLabelText('確認コード（必須）')).toBeInTheDocument();
  });

  it('16文字・26文字以外（例：20文字）の登録コードは送らない', async () => {
    const api = stubApi({ 'GET /auth/session': restricted });
    renderApp('/mfa/enroll');
    await enterCode('ABCD-EFGH-JKLM-NPQR-STUV');
    expect((await screen.findAllByText(new RegExp(m.codeFormat))).length).toBeGreaterThan(0);
    expect(api.calls('POST', '/auth/mfa/enroll')).toHaveLength(0);
  });

  it('スマートフォン：QR は出さず、認証アプリで開くボタン（otpauth:）とキーを前面に出す', async () => {
    setPhone(true);
    stubApi({ 'GET /auth/session': restricted, 'POST /auth/mfa/enroll': () => enrollment });
    renderApp('/mfa/enroll');
    await enterCode();
    const link = await screen.findByRole('link', { name: m.phoneApp });
    expect(link.getAttribute('href')).toMatch(/^otpauth:\/\//);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByTestId('secret-key')).toBeInTheDocument();
  });

  it('otpauth 以外の URI はリンクにしない', async () => {
    setPhone(true);
    stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () => ({ ...enrollment, otpauthUri: 'javascript:alert(1)' }),
    });
    renderApp('/mfa/enroll');
    await enterCode();
    await screen.findByTestId('secret-key');
    expect(screen.queryByRole('link', { name: m.phoneApp })).not.toBeInTheDocument();
  });

  it('登録コードの誤り（401）：項目の誤りと焦点', async () => {
    stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () => problemResponse(401, 'MFA_ENROLLMENT_CODE_INVALID'),
    });
    renderApp('/mfa/enroll');
    await enterCode();
    expect((await screen.findAllByText(new RegExp(m.codeInvalid))).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByLabelText('登録コード（必須）')).toHaveFocus());
  });

  it('登録コードの期限切れ：他の管理者に依頼する案内', async () => {
    stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () => problemResponse(401, 'MFA_ENROLLMENT_CODE_EXPIRED'),
    });
    renderApp('/mfa/enroll');
    await enterCode();
    expect(await screen.findByRole('alert')).toHaveTextContent(m.codeExpired);
  });

  it('取得の失敗（500）：［もう一度取得］で同じコードを送り直せる', async () => {
    let n = 0;
    const api = stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () =>
        ++n === 1 ? problemResponse(500, 'INTERNAL_ERROR') : enrollment,
    });
    renderApp('/mfa/enroll');
    const user = await enterCode();
    expect(await screen.findByRole('alert')).toHaveTextContent(m.fetchFailed);
    await user.click(screen.getByRole('button', { name: messages.auth.form.retryFetch }));
    expect(await screen.findByTestId('secret-key')).toBeInTheDocument();
    expect(api.calls('POST', '/auth/mfa/enroll')).toHaveLength(2);
  });

  it('確認コードが正しい：登録を完了し、ダッシュボードへ', async () => {
    const api = stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () => enrollment,
      'POST /auth/mfa/enroll/confirm': () => makeSession('admin', 'ok'),
    });
    const { router } = renderApp('/mfa/enroll');
    const user = await enterCode();
    await enter(user, await screen.findByLabelText('確認コード（必須）'), '123456');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(api.calls('POST', '/auth/mfa/enroll/confirm')[0]?.body).toEqual({ code: '123456' });
    expect(await screen.findByText(m.done)).toBeInTheDocument();
  });

  it('確認コードの誤り：登録用の文言を項目に出す', async () => {
    stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () => enrollment,
      'POST /auth/mfa/enroll/confirm': () => problemResponse(401, 'MFA_CODE_INVALID'),
    });
    renderApp('/mfa/enroll');
    const user = await enterCode();
    await enter(user, await screen.findByLabelText('確認コード（必須）'), '123456');
    await user.click(screen.getByRole('button', { name: m.submit }));
    const field = screen.getByLabelText('確認コード（必須）');
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAccessibleDescription(/もう一度 QR コードを読み取ってください/);
  });

  it('登録が始まっていない（409）：手順0へ戻す', async () => {
    stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/enroll': () => enrollment,
      'POST /auth/mfa/enroll/confirm': () => problemResponse(409, 'MFA_ENROLLMENT_NOT_STARTED'),
    });
    renderApp('/mfa/enroll');
    const user = await enterCode();
    await enter(user, await screen.findByLabelText('確認コード（必須）'), '123456');
    await user.click(screen.getByRole('button', { name: m.submit }));
    expect(await screen.findByRole('alert')).toHaveTextContent(m.notStarted);
    expect(screen.getByLabelText('登録コード（必須）')).toBeInTheDocument();
  });
});
