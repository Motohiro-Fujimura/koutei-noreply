/**
 * 開発用 seed の管理者（provisionDevAdmin）の DB 試験。SEC-049 ②（登録コードの発行）・RV0-019（作り直し）。
 * 書き込みは、各試験の最後に必ずロールバックするトランザクションの中で行う。
 * 実行：pnpm --filter @app/api test:db
 */
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionDevAdmin, type SeedDb, type SkipReason } from '../prisma/seed/dev.js';
import { ARGON2_OPTIONS } from './auth/argon2-params.js';
import { hashEnrollmentCode } from './auth/enroll-code.js';
import { createPasswordHasher } from './auth/password-hasher.js';
import { loginKeyOf } from './auth/throttle.js';
import { PrismaClient } from './generated/prisma/client.js';

const ownerUrl = process.env['MIGRATION_DATABASE_URL'] ?? '';
const KEY = Buffer.alloc(32, 0x22);
const LOGIN_KEY = Buffer.alloc(32, 0x11);
const hasher = createPasswordHasher({
  params: { ...ARGON2_OPTIONS, memoryCost: 256, timeCost: 1 },
});

let owner: PrismaClient;
beforeAll(() => {
  if (!ownerUrl) throw new Error('scripts/with-test-db.mjs 経由で実行してください（pnpm test:db）');
  if (!new URL(ownerUrl).pathname.includes('test')) {
    throw new Error('試験用ではないデータベースには実行できません');
  }
  owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: ownerUrl }) });
});
afterAll(async () => {
  await owner.$disconnect();
});

class Rollback extends Error {}

/** ロールバックするトランザクションの中で実行する。試験用 DB の既存の管理者は無効にして始める。 */
async function inRollbackTx(fn: (tx: SeedDb & PrismaClient) => Promise<void>): Promise<void> {
  try {
    await owner.$transaction(async (tx) => {
      await tx.user.updateMany({ where: { role: 'admin' }, data: { isActive: false } });
      await fn(tx as unknown as SeedDb & PrismaClient);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

const options = (over: { reset?: boolean; onSkip?: (r: SkipReason) => void } = {}) => ({
  enrollCodeKey: KEY,
  loginKey: LOGIN_KEY,
  reset: over.reset ?? false,
  hashPassword: (p: string) => hasher.hash(p),
  ...(over.onSkip === undefined ? {} : { onSkip: over.onSkip }),
});

describe('開発用 seed の管理者（SEC-049 ②）', () => {
  it('作成：初期パスワード（72時間）と第二要素の登録コード（24時間）を発行し、DB には HMAC だけを保存する', async () => {
    await inRollbackTx(async (tx) => {
      // 開発用の管理者がすでにいる DB（koutei_test に残っている行）は、この試験では作り直しの対象にしない
      await tx.user.deleteMany({ where: { loginId: 'dev-admin' } }).catch(() => undefined);
      const r = await provisionDevAdmin(tx, options());
      expect(r).not.toBeNull();
      if (r === null) return;
      expect(r.action).toBe('created');
      expect(r.enrollmentCode).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
      const row = await tx.user.findUniqueOrThrow({ where: { loginId: 'dev-admin' } });
      expect(row).toMatchObject({
        role: 'admin',
        mustChangePassword: true,
        totpEnrolledAt: null,
        totpSecretEnc: null,
      });
      expect(await hasher.verify(row.passwordHash, r.initialPassword)).toBe(true);
      expect(row.passwordHash).not.toContain(r.initialPassword);
      // 登録コードは平文を持たず、HMAC（32バイト）だけ
      expect(
        Buffer.from(row.mfaEnrollCodeHash ?? []).equals(hashEnrollmentCode(KEY, r.enrollmentCode)),
      ).toBe(true);
      expect(Buffer.from(row.mfaEnrollCodeHash ?? []).toString('utf8')).not.toContain(
        r.enrollmentCode,
      );
      const pwH = ((row.initialPasswordExpiresAt?.getTime() ?? 0) - Date.now()) / 3_600_000;
      const codeH = ((row.mfaEnrollCodeExpiresAt?.getTime() ?? 0) - Date.now()) / 3_600_000;
      expect(pwH).toBeGreaterThan(71.9);
      expect(pwH).toBeLessThanOrEqual(72);
      expect(codeH).toBeGreaterThan(23.9);
      expect(codeH).toBeLessThanOrEqual(24);
    });
  });

  it('有効な管理者がすでにいれば何も作らない（作り直しの指定がなくても、あっても dev-admin 以外には触れない）', async () => {
    await inRollbackTx(async (tx) => {
      const other = randomUUID();
      await tx.user.create({
        data: {
          id: other,
          loginId: `o-${other.slice(0, 8)}`,
          displayName: `o${other.slice(0, 8)}`,
          role: 'admin',
          passwordHash: 'x',
          mustChangePassword: false,
        },
      });
      expect(await provisionDevAdmin(tx, options())).toBeNull();
      expect(await provisionDevAdmin(tx, options({ reset: true }))).toBeNull(); // dev-admin が無い／有効な管理者がいる
      expect((await tx.user.findUniqueOrThrow({ where: { id: other } })).passwordHash).toBe('x');
    });
  });

  it('何もしなかった理由を区別して通知する：有効な管理者がいる／dev-admin が無効（RV1-013）', async () => {
    await inRollbackTx(async (tx) => {
      const reasons: SkipReason[] = [];
      const opts = (reset = false) => options({ reset, onSkip: (r) => reasons.push(r) });
      const other = randomUUID();
      await tx.user.create({
        data: {
          id: other,
          loginId: `o-${other.slice(0, 8)}`,
          displayName: `o${other.slice(0, 8)}`,
          role: 'admin',
          passwordHash: 'x',
          mustChangePassword: false,
        },
      });
      expect(await provisionDevAdmin(tx, opts())).toBeNull();
      expect(reasons).toEqual(['active_admin_exists']);

      // 有効な管理者を1人もいなくして、dev-admin だけを無効な状態で置く
      await tx.user.updateMany({ where: { role: 'admin' }, data: { isActive: false } });
      if ((await tx.user.findUnique({ where: { loginId: 'dev-admin' } })) === null) {
        await tx.user.create({
          data: {
            loginId: 'dev-admin',
            displayName: '開発用の管理者',
            role: 'admin',
            isActive: false,
            passwordHash: 'x',
            mustChangePassword: false,
          },
        });
      }
      reasons.length = 0;
      expect(await provisionDevAdmin(tx, opts())).toBeNull();
      expect(reasons).toEqual(['dev_admin_inactive']);
    });
  });

  it('作り直し（--reset-dev-admin）：dev-admin のパスワード・期限・登録コードを新しくし、第二要素・セッション・ロックを消す', async () => {
    await inRollbackTx(async (tx) => {
      await tx.user.deleteMany({ where: { loginId: 'dev-admin' } }).catch(() => undefined);
      const first = await provisionDevAdmin(tx, options());
      if (first === null) throw new Error('作成できませんでした');
      const row = await tx.user.findUniqueOrThrow({ where: { loginId: 'dev-admin' } });
      // 期限切れ・第二要素の登録済み・ログイン中・ロック中の状態にする
      await tx.user.update({
        where: { id: row.id },
        data: {
          initialPasswordExpiresAt: new Date(Date.now() - 1_000),
          totpSecretEnc: Buffer.alloc(50, 1),
          totpEnrolledAt: new Date(),
          totpLastStep: 5,
        },
      });
      await tx.session.create({
        data: {
          idHash: Buffer.alloc(32, 7),
          userId: row.id,
          csrfToken: 'c',
          absoluteExpiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      const key = loginKeyOf(LOGIN_KEY, 'dev-admin');
      await tx.$executeRaw`INSERT INTO login_throttles (login_key, failed_count, locked_until) VALUES (${key}, 0, now() + interval '15 minutes')`;
      // 指定がなければ作り直さない（別の有効な管理者がいる場合と同じく、触れない）
      await tx.user.create({
        data: {
          loginId: 'other-admin-x',
          displayName: '他の管理者x',
          role: 'admin',
          passwordHash: 'x',
          mustChangePassword: false,
        },
      });
      expect(await provisionDevAdmin(tx, options())).toBeNull();

      const again = await provisionDevAdmin(tx, options({ reset: true }));
      expect(again?.action).toBe('reset');
      if (again === null) return;
      expect(again.initialPassword).not.toBe(first.initialPassword);
      expect(again.enrollmentCode).not.toBe(first.enrollmentCode);
      const after = await tx.user.findUniqueOrThrow({ where: { id: row.id } });
      expect(after).toMatchObject({
        mustChangePassword: true,
        totpSecretEnc: null,
        totpEnrolledAt: null,
        totpLastStep: null,
        isActive: true,
        version: row.version + 1,
      });
      expect((after.initialPasswordExpiresAt?.getTime() ?? 0) > Date.now()).toBe(true);
      expect(await hasher.verify(after.passwordHash, again.initialPassword)).toBe(true);
      expect(await hasher.verify(after.passwordHash, first.initialPassword)).toBe(false);
      expect(
        Buffer.from(after.mfaEnrollCodeHash ?? []).equals(
          hashEnrollmentCode(KEY, again.enrollmentCode),
        ),
      ).toBe(true);
      expect(await tx.session.count({ where: { userId: row.id } })).toBe(0);
      const locks = await tx.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM login_throttles WHERE login_key = ${key}`;
      expect(Number(locks[0]?.n)).toBe(0);
      // ほかの管理者には触れない
      expect(
        (await tx.user.findUniqueOrThrow({ where: { loginId: 'other-admin-x' } })).passwordHash,
      ).toBe('x');
    });
  });
});
