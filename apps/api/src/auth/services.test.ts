import { describe, expect, it, vi } from 'vitest';
import { COMMON_PASSWORDS_MIN_WITHOUT_PWNED, logCommonPasswordsStatus } from './services.js';

function fakeLogger() {
  return { warn: vi.fn(), info: vi.fn() };
}

describe('logCommonPasswordsStatus', () => {
  it('照会が無効で一覧が小さいと警告する', () => {
    const l = fakeLogger();
    logCommonPasswordsStatus(l, 921, false);
    expect(l.warn).toHaveBeenCalledTimes(1);
    expect(l.info).not.toHaveBeenCalled();
  });

  it('照会が有効なら組み込みの一覧だけでも警告せず、件数を info に出す', () => {
    const l = fakeLogger();
    logCommonPasswordsStatus(l, 921, true);
    expect(l.warn).not.toHaveBeenCalled();
    expect(l.info).toHaveBeenCalledWith({ entries: 921, pwnedEnabled: true }, expect.any(String));
  });

  it('照会が無効でも一覧が最小件数に達していれば警告しない（境界値）', () => {
    const l = fakeLogger();
    logCommonPasswordsStatus(l, COMMON_PASSWORDS_MIN_WITHOUT_PWNED - 1, false);
    expect(l.warn).toHaveBeenCalledTimes(1);
    const l2 = fakeLogger();
    logCommonPasswordsStatus(l2, COMMON_PASSWORDS_MIN_WITHOUT_PWNED, false);
    expect(l2.warn).not.toHaveBeenCalled();
    expect(l2.info).toHaveBeenCalledTimes(1);
  });
});
