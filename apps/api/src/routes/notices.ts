/**
 * お知らせ API（DES-059。API 4.7 #8・#54〜#56）。
 *  - #8 `GET /notices/active` は認証なし（ログイン画面を含む全画面の上部の帯）。操作に数えず、保守中も応答する。
 *    返すのは表示期間内のお知らせの本文と期間・停止予定だけ（登録者などは返さない）。
 *  - #54〜#56 は管理者だけ。削除の操作はない。表示を終わらせるには #56 に `endNow: true`（サーバーの時刻で終了。SEC-071）。
 *  - #8 の結果は短くタスクのメモリに持つ（SEC-070）。お知らせを書き込んだタスクでは捨て、他のタスクは期限切れで追いつく。
 *  - 監査には公開した本文を残す（公開する文で秘密ではない。1,000文字以下。SEC-071）。
 *  - 停止予定の警告（3日未満・保守時間帯の外）は保存を止めず、応答の warnings で返す。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  createNoticeRequestSchema,
  fieldError,
  listNoticesQuerySchema,
  noticeOrderIssues,
  toJstIso,
  updateNoticeRequestSchema,
  type ActiveNoticesResponse,
  type Notice,
  type NoticeListResponse,
  type NoticeWithWarnings,
} from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { assertActorStillAdmin } from '../auth/actor.js';
import { auditContextOf, writeAudit, type AuditContext } from '../auth/audit.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import type { Db } from '../auth/sessions.js';
import { maintenanceWarnings } from './notice-warnings.js';
import { authOf, uuidParam, versionConflictError } from './support.js';

const USER_REF = { select: { id: true, displayName: true } } as const;

const NOTICE_SELECT = {
  id: true,
  body: true,
  displayFrom: true,
  displayUntil: true,
  maintenanceStart: true,
  maintenanceEnd: true,
  version: true,
  updatedAt: true,
  createdBy: USER_REF,
  updatedBy: USER_REF,
} as const satisfies Prisma.NoticeSelect;
type NoticeRow = Prisma.NoticeGetPayload<{ select: typeof NOTICE_SELECT }>;

/** #8 が返す件数の上限（画面は最大2件と「ほか N 件」。SEC-070）。 */
export const ACTIVE_NOTICES_MAX = 20;

const iso = (d: Date | null): string | null => (d === null ? null : toJstIso(d));

export function toNoticeDto(row: NoticeRow): Notice {
  return {
    id: row.id,
    body: row.body,
    displayFrom: toJstIso(row.displayFrom),
    displayUntil: toJstIso(row.displayUntil),
    maintenanceStart: iso(row.maintenanceStart),
    maintenanceEnd: iso(row.maintenanceEnd),
    createdBy: row.createdBy,
    version: row.version,
    updatedAt: toJstIso(row.updatedAt),
  };
}

/** 値の前後関係の違反を、項目つきの 400 にする。 */
function orderError(issues: ReturnType<typeof noticeOrderIssues>): AppError {
  return new AppError('VALIDATION_FAILED', {
    detail: `${issues.length} 件の項目を確認してください。`,
    errors: issues.map((i) => fieldError(i.field, i.code)),
  });
}

export function registerNoticeRoutes(app: FastifyInstance, s: AuthServices): void {
  const { config, prisma } = s;
  // #8 の短い保持。世代（gen）で、書き込みの前に始まった読み取りが古い結果を保持し直すのを防ぐ。
  let gen = 0;
  let cached: { gen: number; at: number; value: ActiveNoticesResponse } | null = null;
  const invalidateActive = (): void => {
    gen += 1;
    cached = null;
  };
  const auditCtx = (req: FastifyRequest): AuditContext => auditContextOf(req, config.auditLogIp);

  async function noticeOr404(db: Db, id: string): Promise<NoticeRow> {
    const row = await db.notice.findUnique({ where: { id }, select: NOTICE_SELECT });
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  const conflict = (row: NoticeRow): AppError =>
    versionConflictError({
      resource: 'notice',
      id: row.id,
      deleted: false,
      currentVersion: row.version,
      updatedBy: row.updatedBy ?? row.createdBy,
      updatedAt: row.updatedAt,
      current: toNoticeDto(row),
    });

  // ---- #8 GET /notices/active（認証なし） ----
  app.get(
    '/notices/active',
    // 公開・操作に数えない（セッションを読まないため延長もしない）。保守中も応答する（app.ts の MAINTENANCE_EXEMPT）。
    { config: { policy: policyFor(8) } },
    async (): Promise<ActiveNoticesResponse> => {
      const now = s.now();
      const startedGen = gen;
      if (
        cached !== null &&
        cached.gen === startedGen &&
        now.getTime() >= cached.at &&
        now.getTime() - cached.at < s.activeNoticeCacheMs
      ) {
        return cached.value;
      }
      const rows = await prisma.notice.findMany({
        // 表示期間は「開始 ≤ 現在 < 終了」。
        where: { displayFrom: { lte: now }, displayUntil: { gt: now } },
        select: {
          id: true,
          body: true,
          displayFrom: true,
          displayUntil: true,
          maintenanceStart: true,
          maintenanceEnd: true,
        },
        orderBy: [{ displayFrom: 'desc' }, { id: 'desc' }],
        take: ACTIVE_NOTICES_MAX,
      });
      const value: ActiveNoticesResponse = {
        items: rows.map((r) => ({
          id: r.id,
          body: r.body,
          displayFrom: toJstIso(r.displayFrom),
          displayUntil: toJstIso(r.displayUntil),
          maintenanceStart: iso(r.maintenanceStart),
          maintenanceEnd: iso(r.maintenanceEnd),
        })),
      };
      if (s.activeNoticeCacheMs > 0 && startedGen === gen) {
        cached = { gen: startedGen, at: now.getTime(), value };
      }
      return value;
    },
  );

  // ---- #54 GET /notices ----
  app.get(
    '/notices',
    { config: { policy: policyFor(54) } },
    async (req): Promise<NoticeListResponse> => {
      const query = parseInput(listNoticesQuerySchema, req.query ?? {});
      const [total, rows] = await Promise.all([
        prisma.notice.count(),
        prisma.notice.findMany({
          select: NOTICE_SELECT,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], // 新しい順
          skip: query.offset,
          take: query.limit,
        }),
      ]);
      return { items: rows.map(toNoticeDto), total, limit: query.limit, offset: query.offset };
    },
  );

  // ---- #55 POST /notices ----
  app.post('/notices', { config: { policy: policyFor(55) } }, async (req, reply) => {
    const auth = authOf(req);
    const body = parseInput(createNoticeRequestSchema, req.body ?? {});
    const values = {
      displayFrom: body.displayFrom,
      displayUntil: body.displayUntil,
      maintenanceStart: body.maintenanceStart ?? null,
      maintenanceEnd: body.maintenanceEnd ?? null,
    };
    const issues = noticeOrderIssues(values);
    if (issues.length > 0) throw orderError(issues);
    const now = s.now();
    const ctx = auditCtx(req);

    const row = await s.writeTx(async (tx) => {
      await assertActorStillAdmin(tx, auth);
      const created = await tx.notice.create({
        data: { body: body.body, ...values, createdById: auth.user.id, updatedById: auth.user.id },
        select: { id: true },
      });
      await writeAudit(tx, ctx, {
        action: 'notice.create',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'notice',
        targetId: created.id,
        // 公開する文なので本文を残す（誤って公開した内容・偽の案内を後から確かめられるように。SEC-071）。
        detail: { body: body.body, hasMaintenance: values.maintenanceStart !== null },
      });
      return noticeOr404(tx, created.id);
    });
    invalidateActive();
    const result: NoticeWithWarnings = {
      notice: toNoticeDto(row),
      warnings: maintenanceWarnings(now, values.maintenanceStart, values.maintenanceEnd),
    };
    return reply.code(201).send(result);
  });

  // ---- #56 PATCH /notices/{id} ----
  app.patch('/notices/:id', { config: { policy: policyFor(56) } }, async (req) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const body = parseInput(updateNoticeRequestSchema, req.body ?? {});
    const now = s.now();
    const ctx = auditCtx(req);

    const result = await s.writeTx(async (tx): Promise<NoticeWithWarnings> => {
      await assertActorStillAdmin(tx, auth);
      const current = await noticeOr404(tx, id);
      if (current.version !== body.version) throw conflict(current);

      // 今すぐ終了（endNow）：サーバーの現在時刻で終える。すでに終わっていれば日時は動かさない（終了を延ばさない）。
      // 表示の開始が現在以後（予約中）なら、開始 < 終了の制約を保つため開始を1秒前に寄せる。予約の取り消しにも使える。
      const ending = body.endNow === true && current.displayUntil > now;
      const endedFrom =
        ending && current.displayFrom >= now ? new Date(now.getTime() - 1000) : current.displayFrom;

      const next = {
        body: body.body ?? current.body,
        displayFrom: body.displayFrom ?? endedFrom,
        displayUntil: body.displayUntil ?? (ending ? now : current.displayUntil),
        maintenanceStart:
          body.maintenanceStart === undefined ? current.maintenanceStart : body.maintenanceStart,
        maintenanceEnd:
          body.maintenanceEnd === undefined ? current.maintenanceEnd : body.maintenanceEnd,
      };
      const same = (a: Date | null, b: Date | null): boolean => a?.getTime() === b?.getTime();
      const changedFields = [
        ...(next.body !== current.body ? ['body'] : []),
        ...(!same(next.displayFrom, current.displayFrom) ? ['displayFrom'] : []),
        ...(!same(next.displayUntil, current.displayUntil) ? ['displayUntil'] : []),
        ...(!same(next.maintenanceStart, current.maintenanceStart) ||
        !same(next.maintenanceEnd, current.maintenanceEnd)
          ? ['maintenance']
          : []),
      ];
      // 変更後の値で前後関係を確かめる（片方だけ送られても、保存済みの値と合わせる）。
      const issues = noticeOrderIssues(next);
      if (issues.length > 0) throw orderError(issues);
      if (changedFields.length === 0) return { notice: toNoticeDto(current), warnings: [] };

      const updated = await tx.notice.updateMany({
        where: { id, version: body.version },
        data: {
          ...next,
          version: { increment: 1 },
          updatedAt: now,
          updatedById: auth.user.id,
        },
      });
      if (updated.count === 0) throw conflict(await noticeOr404(tx, id));
      await writeAudit(tx, ctx, {
        action: 'notice.update',
        result: 'success',
        actorUserId: auth.user.id,
        targetType: 'notice',
        targetId: id,
        // 公開した本文を残す（SEC-071）。今すぐ終了による変更かも分かるようにする。
        detail: {
          fields: changedFields,
          body: next.body,
          ...(body.endNow === true ? { endNow: true } : {}),
        },
      });
      // 警告は、停止予定を変えた要求のときだけ（表示期間の変更のたびに出し続けない）。
      const warnings = changedFields.includes('maintenance')
        ? maintenanceWarnings(now, next.maintenanceStart, next.maintenanceEnd)
        : [];
      return { notice: toNoticeDto(await noticeOr404(tx, id)), warnings };
    });
    invalidateActive();
    return result;
  });
}
