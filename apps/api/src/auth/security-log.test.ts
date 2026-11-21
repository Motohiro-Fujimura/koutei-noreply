import { describe, expect, it, vi } from 'vitest';
import { SECURITY_LOG_EVENTS } from '@app/shared';
import { writeAudit, type AuditContext } from './audit.js';
import { securityEventsOf, type EventLog } from './security-log.js';
import type { Db } from './sessions.js';

const names = (e: Parameters<typeof securityEventsOf>[0]): string[] =>
  securityEventsOf(e).map((x) => x.event);

describe('securityEventsOf（警報の元になる事象。SEC-006・ADR-011 決定 5）', () => {
  it('管理者に関わる事象は admin_event（種類を添える）', () => {
    const [e] = securityEventsOf({
      action: 'security.admin_event',
      result: 'success',
      targetId: 'u1',
      detail: { event: 'mfa_reset' },
    });
    expect(e).toMatchObject({
      event: 'admin_event',
      fields: { adminEvent: 'mfa_reset', targetUserId: 'u1' },
    });
  });

  it('ロックの確定：一般の利用者は account_locked だけ、管理者は admin_account_locked も', () => {
    const base = {
      action: 'auth.login',
      result: 'failure' as const,
      targetId: 'u1',
      reasonCode: 'bad_credentials',
      detail: { lockedNow: true },
    };
    expect(names({ ...base, targetRole: 'member' })).toEqual(['account_locked']);
    expect(names({ ...base, targetRole: 'admin' })).toEqual([
      'account_locked',
      'admin_account_locked',
    ]);
    // 存在しない ID（権限が分からない）は管理者として数えない
    expect(names(base)).toEqual(['account_locked']);
  });

  it('ロックされていない失敗は、ログインでは事象にしない（監査ログの写しで数える）', () => {
    expect(
      names({ action: 'auth.login', result: 'failure', reasonCode: 'bad_credentials' }),
    ).toEqual([]);
  });

  it('ロック中の ID への試行は locked_attempt（account_locked にはしない）', () => {
    expect(
      names({ action: 'auth.login', result: 'failure', reasonCode: 'locked', targetRole: 'admin' }),
    ).toEqual(['locked_attempt']);
  });

  it('第二要素の誤りは mfa_failure、再認証の誤りは reauth_failure（ロックの確定と同時なら両方）', () => {
    expect(
      names({ action: 'auth.mfa.verify', result: 'failure', reasonCode: 'mfa_invalid' }),
    ).toEqual(['mfa_failure']);
    expect(
      names({
        action: 'auth.mfa.verify',
        result: 'failure',
        reasonCode: 'mfa_invalid',
        detail: { lockedNow: true },
        targetRole: 'admin',
      }),
    ).toEqual(['account_locked', 'admin_account_locked', 'mfa_failure']);
    expect(
      names({ action: 'auth.reauth', result: 'failure', reasonCode: 'bad_credentials' }),
    ).toEqual(['reauth_failure']);
    // 成功は事象にしない
    expect(names({ action: 'auth.mfa.verify', result: 'success' })).toEqual([]);
  });

  it('CSV の出力は csv_export（行数を添える。名前・条件は添えない）', () => {
    const [e] = securityEventsOf({
      action: 'csv.export',
      result: 'success',
      actorUserId: 'u1',
      detail: { rowCount: 12, filter: { keyword: '秘密' } },
    });
    expect(e).toEqual({ event: 'csv_export', fields: { userId: 'u1', rowCount: 12 } });
  });

  it('返す事象の名前はすべて共有の一覧にある（アラームの条件の名前を勝手に増やさない）', () => {
    const all = [
      names({ action: 'security.admin_event', result: 'success' }),
      names({
        action: 'auth.mfa.enroll',
        result: 'failure',
        detail: { lockedNow: true },
        targetRole: 'admin',
      }),
      names({ action: 'csv.export', result: 'success' }),
    ].flat();
    for (const n of all) expect(SECURITY_LOG_EVENTS as readonly string[]).toContain(n);
  });
});

describe('writeAudit の写し（SEC-012）', () => {
  const fakeDb = (): { db: Db; create: ReturnType<typeof vi.fn> } => {
    const create = vi.fn(() => Promise.resolve({}));
    return { db: { auditLog: { create } } as unknown as Db, create };
  };
  const logs = (): {
    log: EventLog;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
  } => {
    const info = vi.fn();
    const warn = vi.fn();
    return { log: { info, warn }, info, warn };
  };
  const ctx = (log?: EventLog): AuditContext => ({
    requestId: 'r1',
    ip: '203.0.113.1',
    ...(log === undefined ? {} : { log }),
  });

  it('DB に書いたあと、監査ログの写し（audit）を出す。detail は伏せ字を通した値で、IP・要求 ID は入れない', async () => {
    const { db, create } = fakeDb();
    const { log, info } = logs();
    await writeAudit(db, ctx(log), {
      action: 'user.update',
      result: 'success',
      actorUserId: 'a1',
      targetType: 'user',
      targetId: 'u1',
      detail: { displayName: '新しい名前', password: 'Secret-pw-123' },
    });
    expect(create).toHaveBeenCalledTimes(1);
    const [obj, msg] = info.mock.calls[0] as [Record<string, unknown>, string];
    expect(msg).toBe('audit');
    expect(JSON.stringify(obj)).not.toContain('Secret-pw-123');
    expect(obj).toMatchObject({
      audit: { action: 'user.update', result: 'success', targetId: 'u1' },
    });
    expect(JSON.stringify(obj)).not.toContain('203.0.113.1');
  });

  it('写しには自由入力の文（本文・名前・ファイル名・検索語）を出さない。数・真偽・ID・固定語彙・配列の件数だけ（SEC-113）', async () => {
    const { db, create } = fakeDb();
    const { log, info } = logs();
    const id = '3f2c9c7e-4a1b-4c52-9d3e-0123456789ab';
    await writeAudit(db, ctx(log), {
      action: 'csv.export',
      result: 'success',
      actorUserId: 'a1',
      targetType: 'csv_import',
      targetId: id,
      detail: {
        body: 'お知らせの本文 山田太郎',
        name: { from: '旧名', to: '新名' },
        fileName: '個人名.csv',
        filter: { q: '検索語' },
        rowCount: 12,
        hasMaintenance: true,
        importId: id,
        event: 'mfa_reset',
        source: 'csv_import',
        order: [id, id, id],
      },
    });
    const [obj] = info.mock.calls[0] as [{ audit: { detail: Record<string, unknown> } }];
    expect(obj.audit.detail).toEqual({
      rowCount: 12,
      hasMaintenance: true,
      importId: id,
      event: 'mfa_reset',
      source: 'csv_import',
      orderCount: 3,
    });
    const text = JSON.stringify(obj);
    for (const secret of ['お知らせの本文', '山田太郎', '旧名', '個人名.csv', '検索語']) {
      expect(text).not.toContain(secret);
    }
    // 正本の DB にはそのまま書く
    expect(JSON.stringify(create.mock.calls[0])).toContain('お知らせの本文');
  });

  it('警報の事象は warn で securityEvent 付きに出す。targetRole は DB に保存しない', async () => {
    const { db, create } = fakeDb();
    const { log, warn } = logs();
    await writeAudit(db, ctx(log), {
      action: 'auth.login',
      result: 'failure',
      targetType: 'user',
      targetId: 'u1',
      reasonCode: 'bad_credentials',
      detail: { lockedNow: true },
      targetRole: 'admin',
    });
    expect(warn.mock.calls.map((c) => (c[0] as { securityEvent: string }).securityEvent)).toEqual([
      'account_locked',
      'admin_account_locked',
    ]);
    expect(JSON.stringify(create.mock.calls[0])).not.toContain('targetRole');
  });

  it('ロガーがなくても、ロガーが例外を投げても、記録は成功する', async () => {
    const { db } = fakeDb();
    await expect(
      writeAudit(db, ctx(), { action: 'auth.logout', result: 'success' }),
    ).resolves.toBeUndefined();
    const broken: EventLog = {
      info: () => {
        throw new Error('log down');
      },
      warn: () => undefined,
    };
    await expect(
      writeAudit(db, ctx(broken), { action: 'auth.logout', result: 'success' }),
    ).resolves.toBeUndefined();
  });

  it('DB への書き込みが失敗したら、写しは出さない（記録のないものをログに残さない）', async () => {
    const create = vi.fn(() => Promise.reject(new Error('db')));
    const { log, info } = logs();
    await expect(
      writeAudit({ auditLog: { create } } as unknown as Db, ctx(log), {
        action: 'auth.logout',
        result: 'success',
      }),
    ).rejects.toThrow('db');
    expect(info).not.toHaveBeenCalled();
  });
});
