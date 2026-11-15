/**
 * ユーザー管理 API（DES-055。API 4.2 #9〜#18）。管理者だけが使う（#18 の名簿は全員）。
 *  - 表示名・権限・有効／無効・匿名化など変更番号を進める列の更新は書き込みトランザクション（createWriteTransaction）を通す。
 *  - パスワード・第二要素の列だけの更新は「認証の内部の更新」で、書き込みの直列化のロックを取らない（データ編 2.2.1）。
 *  - 重い計算（Argon2）はロックを取る前に済ませる。
 *  - 重要な管理操作（#10 の管理者の登録・#12 の権限の変更・#15・#16・#17）は、直近5分以内の再認証（#64）を要する。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ANONYMIZED_NAME_PREFIX,
  createUserRequestSchema,
  ENROLL_CODE_VALID_HOURS,
  INITIAL_PASSWORD_VALID_HOURS,
  isUuid,
  passwordResetRequestSchema,
  toJstIso,
  updateUserRequestSchema,
  versionRequestSchema,
  type DirectoryEntry,
  type User,
  type UserWithEnrollmentCode,
} from '@app/shared';
import { fieldError } from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { findSqlState } from '../db/sql-state.js';
import { uniqueViolationFields } from '../db/unique-violation.js';
import { auditContextOf, writeAdminEvent, writeAudit, type AuditContext } from '../auth/audit.js';
import { asBytes } from '../auth/crypto.js';
import { generateEnrollmentCode, hashEnrollmentCode } from '../auth/enroll-code.js';
import type { AuthServices } from '../auth/services.js';
import { deleteUserSessions, isReauthFresh, type AuthContext, type Db } from '../auth/sessions.js';
import { clearThrottle, loginKeyOf } from '../auth/throttle.js';

/** 応答に出す列（パスワードのハッシュ・TOTP の秘密・登録コードの HMAC は選ばない。NFR-019）。 */
const USER_SELECT = {
  id: true,
  loginId: true,
  displayName: true,
  role: true,
  isActive: true,
  mustChangePassword: true,
  initialPasswordExpiresAt: true,
  totpEnrolledAt: true,
  mfaEnrollCodeExpiresAt: true,
  anonymizedAt: true,
  createdAt: true,
  updatedAt: true,
  version: true,
} as const satisfies Prisma.UserSelect;

type UserRow = Prisma.UserGetPayload<{ select: typeof USER_SELECT }>;

/** 匿名化済みの利用者のパスワードのハッシュ。Argon2id の形式ではなく、どの入力にも一致しない。 */
const INVALID_PASSWORD_HASH = '!anonymized';

const HOUR_MS = 3_600_000;

const iso = (d: Date | null): string | null => (d === null ? null : toJstIso(d));

export function toUserDto(row: UserRow): User {
  return {
    id: row.id,
    loginId: row.loginId,
    displayName: row.displayName,
    role: row.role,
    isActive: row.isActive,
    mustChangePassword: row.mustChangePassword,
    initialPasswordExpiresAt: iso(row.initialPasswordExpiresAt),
    mfaEnrolled: row.totpEnrolledAt !== null,
    mfaEnrollCodeExpiresAt: iso(row.mfaEnrollCodeExpiresAt),
    anonymizedAt: iso(row.anonymizedAt),
    createdAt: toJstIso(row.createdAt),
    updatedAt: toJstIso(row.updatedAt),
    version: row.version,
  };
}

/** パスの `{id}`。UUID でなければ 404（API 2.1）。 */
function userIdParam(req: FastifyRequest): string {
  const id = (req.params as { id?: unknown }).id;
  if (typeof id !== 'string' || !isUuid(id)) throw new AppError('NOT_FOUND');
  return id;
}

function authOf(req: FastifyRequest): AuthContext {
  if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
  return req.auth;
}

const ADMIN_ONLY = { mode: 'session', roles: ['admin'] } as const;
const ADMIN_REAUTH = { ...ADMIN_ONLY, reauth: true } as const;

export function registerUserRoutes(app: FastifyInstance, s: AuthServices): void {
  const { config, prisma } = s;
  const auditCtx = (req: FastifyRequest): AuditContext => auditContextOf(req, config.auditLogIp);

  /** 登録コードの発行（SEC-001）。平文は応答に1度だけ返し、DB には HMAC だけを保存する。 */
  function issueEnrollmentCode(now: Date, issuedBy: string) {
    const code = generateEnrollmentCode();
    return {
      code,
      columns: {
        mfaEnrollCodeHash: asBytes(hashEnrollmentCode(config.auth.enrollCodeHmacKey, code)),
        mfaEnrollCodeExpiresAt: new Date(now.getTime() + ENROLL_CODE_VALID_HOURS * HOUR_MS),
        mfaEnrollCodeIssuedById: issuedBy,
      },
    };
  }

  const clearTotpColumns = {
    totpSecretEnc: null,
    totpEnrolledAt: null,
    totpLastStep: null,
    mfaEnrollCodeHash: null,
    mfaEnrollCodeExpiresAt: null,
    mfaEnrollCodeIssuedById: null,
  } as const;

  /** 直近5分以内の再認証がなければ 403 REAUTH_REQUIRED（SEC-007）。 */
  function requireReauth(auth: AuthContext): void {
    if (!isReauthFresh(auth.session, s.now())) throw new AppError('REAUTH_REQUIRED');
  }

  /**
   * 書き込みのトランザクションの最初に、実行者が今も有効な管理者であることを確かめ直す（RV1-007）。
   * 「自分自身への操作の禁止」だけでは、管理者 A・B が同時に互いを降格・無効化したとき両方が通り、管理者が0人になる。
   * 書き込みの直列化のロックの中で読み直すので、先に確定した側の結果が見える（後の要求は 403 になる）。
   */
  async function assertActorStillAdmin(db: Db, auth: AuthContext): Promise<void> {
    const actor = await db.user.findUnique({
      where: { id: auth.user.id },
      select: { role: true, isActive: true, anonymizedAt: true },
    });
    if (
      actor === null ||
      actor.role !== 'admin' ||
      !actor.isActive ||
      actor.anonymizedAt !== null
    ) {
      throw new AppError('FORBIDDEN');
    }
  }

  /** 一意制約の違反（競合）を、項目ごとの 409 DUPLICATE_VALUE にする（RV1-006）。違反でなければそのまま返す。 */
  function toDuplicateError(err: unknown): unknown {
    if (findSqlState(err) !== '23505') return err;
    const fields = uniqueViolationFields(err);
    return new AppError('DUPLICATE_VALUE', {
      ...(fields.length === 0 ? {} : { errors: fields.map((f) => fieldError(f, 'DUPLICATE')) }),
    });
  }

  async function findOr404(db: Db, id: string): Promise<UserRow> {
    const row = await db.user.findUnique({ where: { id }, select: USER_SELECT });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  /** 版番号の不一致（409）。最後に更新した人・日時・現在の内容を返す（API 2.5）。 */
  async function versionConflict(db: Db, id: string): Promise<AppError> {
    const row = await db.user.findUnique({
      where: { id },
      select: { ...USER_SELECT, updatedBy: { select: { id: true, displayName: true } } },
    });
    if (row === null) throw new AppError('NOT_FOUND');
    const { updatedBy, ...user } = row;
    const when = toJstIso(user.updatedAt).replace('T', ' ').slice(0, 19);
    return new AppError('VERSION_CONFLICT', {
      detail:
        updatedBy === null
          ? '他の人が先に更新しています。最新の内容を読み込んでください。'
          : `${updatedBy.displayName}さんが ${when} に更新しています。最新の内容を読み込んでください。`,
      conflict: {
        resource: 'user',
        id,
        deleted: false,
        currentVersion: user.version,
        lastUpdatedBy: updatedBy,
        lastUpdatedAt: toJstIso(user.updatedAt),
        current: toUserDto(user),
      },
    });
  }

  /** 表示名・ログイン ID の重複（409 DUPLICATE_VALUE）。 */
  async function assertNoDuplicate(
    db: Db,
    p: { loginId?: string; displayName?: string; exceptId?: string },
  ): Promise<void> {
    const or: Prisma.UserWhereInput[] = [];
    if (p.loginId !== undefined) or.push({ loginId: p.loginId });
    if (p.displayName !== undefined) or.push({ displayName: p.displayName });
    if (or.length === 0) return;
    const rows = await db.user.findMany({
      where: { OR: or, ...(p.exceptId === undefined ? {} : { id: { not: p.exceptId } }) },
      select: { loginId: true, displayName: true },
    });
    const errors = [
      ...(p.loginId !== undefined && rows.some((r) => r.loginId === p.loginId)
        ? [fieldError('loginId', 'DUPLICATE')]
        : []),
      ...(p.displayName !== undefined && rows.some((r) => r.displayName === p.displayName)
        ? [fieldError('displayName', 'DUPLICATE')]
        : []),
    ];
    if (errors.length > 0) throw new AppError('DUPLICATE_VALUE', { errors });
  }

  // ---- #9 GET /users ----
  app.get('/users', { config: { policy: ADMIN_ONLY } }, async () => {
    const rows = await prisma.user.findMany({
      select: USER_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { items: rows.map(toUserDto) };
  });

  // ---- #18 GET /users/directory ----
  // 表示名順は Intl.Collator（日本語）で並べる。DB の照合順序（dev は C、RDS は別）に依存させない（B-14）。
  app.get('/users/directory', { config: { policy: { mode: 'session' } } }, async (req) => {
    const auth = authOf(req);
    let where: Prisma.UserWhereInput = {};
    if (auth.user.role !== 'admin') {
      // 担当者・閲覧者は、自分がメンバーのプロジェクトの共通のメンバー（と自分）だけ。
      const mine = await prisma.projectMember.findMany({
        where: { userId: auth.user.id, deletedAt: null },
        select: { projectId: true },
      });
      const mates = await prisma.projectMember.findMany({
        where: { projectId: { in: mine.map((m) => m.projectId) }, deletedAt: null },
        select: { userId: true },
        distinct: ['userId'],
      });
      where = { id: { in: [auth.user.id, ...mates.map((m) => m.userId)] } };
    }
    const rows = await prisma.user.findMany({
      where,
      select: { id: true, displayName: true, isActive: true },
    });
    const collator = new Intl.Collator('ja');
    const items: DirectoryEntry[] = rows.sort(
      (a, b) => collator.compare(a.displayName, b.displayName) || a.id.localeCompare(b.id),
    );
    return { items };
  });

  // ---- #10 POST /users ----
  app.post('/users', { config: { policy: ADMIN_ONLY } }, async (req, reply) => {
    const auth = authOf(req);
    const body = parseInput(createUserRequestSchema, req.body ?? {});
    // 管理者権限のユーザーの登録は、再認証を要する（SEC-001・SEC-007）。
    if (body.role === 'admin') requireReauth(auth);
    await s.passwordPolicy.assertAcceptable({
      field: 'initialPassword',
      password: body.initialPassword,
      loginId: body.loginId,
    });
    const passwordHash = await s.hasher.hash(body.initialPassword); // ロックの前
    const now = s.now();
    const ctx = auditCtx(req);

    const result = await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      await assertNoDuplicate(tx, { loginId: body.loginId, displayName: body.displayName });
      const enroll = body.role === 'admin' ? issueEnrollmentCode(now, auth.user.id) : null;
      let row: UserRow;
      try {
        row = await tx.user.create({
          data: {
            loginId: body.loginId,
            displayName: body.displayName,
            role: body.role,
            passwordHash,
            mustChangePassword: true,
            initialPasswordExpiresAt: new Date(
              now.getTime() + INITIAL_PASSWORD_VALID_HOURS * HOUR_MS,
            ),
            updatedById: auth.user.id,
            ...(enroll?.columns ?? {}),
          },
          select: USER_SELECT,
        });
      } catch (err) {
        throw toDuplicateError(err);
      }
      await writeAudit(tx, ctx, {
        action: 'user.create',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'user',
        targetId: row.id,
        detail: { role: row.role },
      });
      if (enroll !== null) {
        await writeAudit(tx, ctx, {
          action: 'auth.mfa.enroll_code.issue',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'user',
          targetId: row.id,
        });
        await writeAdminEvent(tx, ctx, {
          event: 'admin_created',
          actorUserId: auth.user.id,
          targetUserId: row.id,
        });
      }
      return { row, enrollmentCode: enroll?.code };
    });

    const dto: UserWithEnrollmentCode = {
      ...toUserDto(result.row),
      ...(result.enrollmentCode === undefined ? {} : { enrollmentCode: result.enrollmentCode }),
    };
    return reply.code(201).send(dto);
  });

  // ---- #11 GET /users/{id} ----
  app.get('/users/:id', { config: { policy: ADMIN_ONLY } }, async (req) => {
    return toUserDto(await findOr404(prisma, userIdParam(req)));
  });

  // ---- #12 PATCH /users/{id} ----
  app.patch('/users/:id', { config: { policy: ADMIN_ONLY } }, async (req) => {
    const auth = authOf(req);
    const id = userIdParam(req);
    const body = parseInput(updateUserRequestSchema, req.body ?? {});
    const before = await findOr404(prisma, id);
    const roleChanges = body.role !== undefined && body.role !== before.role;
    // 自分の権限は変えられない（表示名は自分でも可。REQ-060）。
    if (roleChanges && id === auth.user.id) throw new AppError('SELF_OPERATION_NOT_ALLOWED');
    // 権限を変える要求は再認証を要する（SEC-007）。
    if (roleChanges) requireReauth(auth);
    const now = s.now();
    const ctx = auditCtx(req);

    const result = await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const current = await findOr404(tx, id);
      if (current.anonymizedAt !== null) throw new AppError('USER_ANONYMIZED');
      if (current.version !== body.version) throw await versionConflict(tx, id);

      const nameChanges =
        body.displayName !== undefined && body.displayName !== current.displayName;
      const changesRole = body.role !== undefined && body.role !== current.role;
      if (!nameChanges && !changesRole) return { row: current, enrollmentCode: undefined };
      if (nameChanges) await assertNoDuplicate(tx, { displayName: body.displayName, exceptId: id });

      const promoted = changesRole && body.role === 'admin';
      const enroll = promoted ? issueEnrollmentCode(now, auth.user.id) : null;
      const data: Prisma.UserUncheckedUpdateManyInput = {
        version: { increment: 1 },
        updatedAt: now,
        updatedById: auth.user.id,
        ...(nameChanges ? { displayName: body.displayName } : {}),
        // 権限が変わると第二要素の前提が変わる。第二要素を消し、管理者になる場合は登録コードを発行する（SEC-001）。
        ...(changesRole ? { role: body.role, ...clearTotpColumns } : {}),
        ...(enroll?.columns ?? {}),
      };
      let updated: { count: number };
      try {
        updated = await tx.user.updateMany({ where: { id, version: body.version }, data });
      } catch (err) {
        throw toDuplicateError(err);
      }
      if (updated.count === 0) throw await versionConflict(tx, id);
      if (changesRole) await deleteUserSessions(tx, id); // 権限の変更で対象のセッションをすべて削除（ADR-003）

      const row = await findOr404(tx, id);
      await writeAudit(tx, ctx, {
        action: 'user.update',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'user',
        targetId: id,
        detail: {
          ...(changesRole ? { role: { from: current.role, to: body.role } } : {}),
          ...(nameChanges ? { fields: ['displayName'] } : {}),
        },
      });
      if (enroll !== null) {
        await writeAudit(tx, ctx, {
          action: 'auth.mfa.enroll_code.issue',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'user',
          targetId: id,
        });
        await writeAdminEvent(tx, ctx, {
          event: 'admin_promoted',
          actorUserId: auth.user.id,
          targetUserId: id,
        });
      }
      return { row, enrollmentCode: enroll?.code };
    });

    const dto: UserWithEnrollmentCode = {
      ...toUserDto(result.row),
      ...(result.enrollmentCode === undefined ? {} : { enrollmentCode: result.enrollmentCode }),
    };
    return dto;
  });

  /** #13・#14：有効・無効の切り替え。 */
  function registerActiveToggle(path: 'deactivate' | 'activate'): void {
    const active = path === 'activate';
    app.post(`/users/:id/${path}`, { config: { policy: ADMIN_ONLY } }, async (req) => {
      const auth = authOf(req);
      const id = userIdParam(req);
      const body = parseInput(versionRequestSchema, req.body ?? {});
      if (!active && id === auth.user.id) throw new AppError('SELF_OPERATION_NOT_ALLOWED');
      const now = s.now();
      const ctx = auditCtx(req);
      return s.writeTx(async (tx) => {
        await assertActorStillAdmin(tx, auth);
        const current = await findOr404(tx, id);
        if (current.anonymizedAt !== null) throw new AppError('USER_ANONYMIZED');
        // 対象が管理者のときは再認証を要する（SEC-056、C-26 案B）。担当者・閲覧者は従来どおり。
        if (current.role === 'admin') requireReauth(auth);
        if (current.version !== body.version) throw await versionConflict(tx, id);
        const updated = await tx.user.updateMany({
          where: { id, version: body.version },
          data: {
            isActive: active,
            version: { increment: 1 },
            updatedAt: now,
            updatedById: auth.user.id,
          },
        });
        if (updated.count === 0) throw await versionConflict(tx, id);
        // 無効化：対象のセッションをすべて削除。既存タスクの担当者欄・履歴には表示名が残る。
        if (!active) await deleteUserSessions(tx, id);
        await writeAudit(tx, ctx, {
          action: active ? 'user.activate' : 'user.deactivate',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'user',
          targetId: id,
        });
        // 他の全管理者への通知の元（管理者の無効化・再有効化のみ。SEC-056）。
        if (current.role === 'admin') {
          await writeAdminEvent(tx, ctx, {
            event: active ? 'admin_reactivated' : 'admin_deactivated',
            actorUserId: auth.user.id,
            targetUserId: id,
          });
        }
        return toUserDto(await findOr404(tx, id));
      });
    });
  }
  registerActiveToggle('deactivate');
  registerActiveToggle('activate');

  // ---- #15 POST /users/{id}/password-reset ----
  app.post('/users/:id/password-reset', { config: { policy: ADMIN_REAUTH } }, async (req) => {
    const auth = authOf(req);
    const id = userIdParam(req);
    const body = parseInput(passwordResetRequestSchema, req.body ?? {});
    // 自分のパスワードは /auth/password で変える。
    if (id === auth.user.id) throw new AppError('SELF_OPERATION_NOT_ALLOWED');
    const target = await findOr404(prisma, id);
    if (target.anonymizedAt !== null) throw new AppError('USER_ANONYMIZED');
    await s.passwordPolicy.assertAcceptable({
      field: 'initialPassword',
      password: body.initialPassword,
      loginId: target.loginId,
    });
    const passwordHash = await s.hasher.hash(body.initialPassword);
    const now = s.now();
    const ctx = auditCtx(req);

    // パスワードの列だけの更新（認証の内部の更新）。書き込みの直列化のロックは取らない。
    return prisma.$transaction(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const updated = await tx.user.updateMany({
        where: { id, version: body.version, anonymizedAt: null },
        data: {
          passwordHash,
          mustChangePassword: true,
          initialPasswordExpiresAt: new Date(
            now.getTime() + INITIAL_PASSWORD_VALID_HOURS * HOUR_MS,
          ),
          version: { increment: 1 },
          updatedAt: now,
          updatedById: auth.user.id,
        },
      });
      if (updated.count === 0) throw await versionConflict(tx, id);
      await deleteUserSessions(tx, id);
      // ロックの解除（データ編 2.2.3）。
      await clearThrottle(tx, loginKeyOf(config.auth.loginKeyHmacKey, target.loginId));
      await writeAudit(tx, ctx, {
        action: 'auth.password.reset',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'user',
        targetId: id,
      });
      if (target.role === 'admin') {
        await writeAdminEvent(tx, ctx, {
          event: 'admin_password_reset',
          actorUserId: auth.user.id,
          targetUserId: id,
        });
      }
      return toUserDto(await findOr404(tx, id));
    });
  });

  // ---- #16 POST /users/{id}/mfa-reset ----
  app.post('/users/:id/mfa-reset', { config: { policy: ADMIN_REAUTH } }, async (req) => {
    const auth = authOf(req);
    const id = userIdParam(req);
    const body = parseInput(versionRequestSchema, req.body ?? {});
    if (id === auth.user.id) throw new AppError('SELF_OPERATION_NOT_ALLOWED'); // 自分自身は不可（REQ-060）
    const now = s.now();
    const ctx = auditCtx(req);

    const result = await prisma.$transaction(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const current = await findOr404(tx, id);
      if (current.anonymizedAt !== null) throw new AppError('USER_ANONYMIZED');
      // 登録コードは対象が管理者のときだけ発行する（SEC-025）。未登録でも成功（冪等）。
      const enroll = current.role === 'admin' ? issueEnrollmentCode(now, auth.user.id) : null;
      const updated = await tx.user.updateMany({
        where: { id, version: body.version },
        data: {
          ...clearTotpColumns,
          ...(enroll?.columns ?? {}),
          version: { increment: 1 },
          updatedAt: now,
          updatedById: auth.user.id,
        },
      });
      if (updated.count === 0) throw await versionConflict(tx, id);
      await deleteUserSessions(tx, id);
      await writeAudit(tx, ctx, {
        action: 'auth.mfa.reset',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'user',
        targetId: id,
      });
      if (enroll !== null) {
        await writeAudit(tx, ctx, {
          action: 'auth.mfa.enroll_code.issue',
          result: 'success',
          actorUserId: auth.user.id,
          targetType: 'user',
          targetId: id,
        });
        await writeAdminEvent(tx, ctx, {
          event: 'mfa_reset',
          actorUserId: auth.user.id,
          targetUserId: id,
        });
      }
      return { row: await findOr404(tx, id), enrollmentCode: enroll?.code };
    });

    const dto: UserWithEnrollmentCode = {
      ...toUserDto(result.row),
      ...(result.enrollmentCode === undefined ? {} : { enrollmentCode: result.enrollmentCode }),
    };
    return dto;
  });

  // ---- #17 POST /users/{id}/anonymize ----
  app.post('/users/:id/anonymize', { config: { policy: ADMIN_REAUTH } }, async (req) => {
    const auth = authOf(req);
    const id = userIdParam(req);
    const body = parseInput(versionRequestSchema, req.body ?? {});
    const now = s.now();
    const ctx = auditCtx(req);

    return s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const current = await findOr404(tx, id);
      if (current.anonymizedAt !== null) throw new AppError('USER_ANONYMIZED');
      if (current.isActive) throw new AppError('USER_ACTIVE'); // 先に無効化が必要
      if (current.version !== body.version) throw await versionConflict(tx, id);

      const [{ n } = { n: 0n }] = await tx.$queryRaw<
        { n: bigint }[]
      >`SELECT nextval('anonymize_seq') AS n`;
      // 表示名・ログイン ID を置き換える（データ編 2.4。履歴・タスクは利用者 ID を持つため全画面に反映される）。
      const updated = await tx.user.updateMany({
        where: { id, version: body.version },
        data: {
          displayName: `${ANONYMIZED_NAME_PREFIX}${String(n).padStart(4, '0')}`,
          loginId: `anon-${id.replaceAll('-', '').slice(0, 12)}`,
          passwordHash: INVALID_PASSWORD_HASH,
          mustChangePassword: false,
          initialPasswordExpiresAt: null,
          ...clearTotpColumns,
          anonymizedAt: now,
          version: { increment: 1 },
          updatedAt: now,
          updatedById: auth.user.id,
        },
      });
      if (updated.count === 0) throw await versionConflict(tx, id);
      await deleteUserSessions(tx, id);
      // 元のログイン ID の HMAC を持つ試行の行を消す（仮名の情報を残さない。SEC-061）。
      await clearThrottle(tx, loginKeyOf(config.auth.loginKeyHmacKey, current.loginId));
      await writeAudit(tx, ctx, {
        action: 'user.anonymize',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'user',
        targetId: id,
      });
      return toUserDto(await findOr404(tx, id));
    });
  });
}
