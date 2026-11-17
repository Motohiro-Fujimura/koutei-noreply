/**
 * CSV 取り込み API（API 4.10 #59〜#63。DES-063・064・066）。3 段階：
 *   ①アップロードと全行の検査（登録しない。#59）→ ②確認と担当者名の対応付け（#60・#61）→ ③確定（#62。全件か 0 件）。
 * 取り込み途中のデータは `csv_imports`・`csv_import_rows` に 24 時間だけ置く（ファイルの原本は保存しない）。
 *  - 管理者だけ。取り込みは作った本人だけが参照・更新・確定・破棄できる（他の管理者は 404）。
 *  - #62 は再認証が必須（権限表の `reauth: true`。ガードが REAUTH_REQUIRED を返す）。確定の同時実行は全体で 1 本
 *    （2 本目は 409 IMPORT_IN_PROGRESS。専用の advisory lock で、ECS のタスクをまたいで守る。RV5-004。`writeTx` の `csv-commit`）。
 *  - 検査（CPU）は作業用スレッドで動かし（10 秒で強制的に止める。SEC-097）、書き込みのロックの外で済ませる。
 *    確定の書き込みだけをロックの中で行う（データ編 2.7(3)）。
 */
import { createHash, randomUUID } from 'node:crypto';
import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  CSV_LIMITS,
  assigneeMappingRequestSchema,
  commitImportRequestSchema,
  fieldError,
  toJstIso,
  type CommitImportResponse,
  type CsvRowError,
  type FieldError,
  type ImportSummary,
  type ImportWarning,
} from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { Prisma } from '../db/client.js';
import { assertActorStillAdmin } from '../auth/actor.js';
import { auditContextOf, writeAudit, type AuditContext } from '../auth/audit.js';
import { policyFor } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import type { AuthContext, Db } from '../auth/sessions.js';
import {
  memberCandidates,
  memoOverflowErrors,
  unmappedNames,
  type AssigneeMapping,
} from '../csv/import-model.js';
import type { ImportRowData, StoredSummary, ValidationRefs } from '../csv/validate.js';
import { validateCsvInWorker } from '../csv/validate-in-worker.js';
import { authOf, deferInput, uuidParam, versionConflictError } from './support.js';
import { commitImportRows } from './csv-commit.js';

type CsvImportRecord = Prisma.CsvImportGetPayload<object>;

const ROW_INSERT_CHUNK = 1_000;
const FILE_NAME_MAX = 255;
const SOURCE_NO_MAX = 20;
const NO_FILE_NAME = 'upload.csv';
/**
 * 知らない見出しのうち、載せきれなかった件数を保存する警告のコード（`csv_imports` に列を足さずに済ませるため、
 * `warnings` に入れて保存し、応答では `unknownColumnCount` に直して警告からは外す）。
 */
const UNKNOWN_COLUMNS_OMITTED = 'UNKNOWN_COLUMNS_OMITTED';

/** アップロードされたファイル名：パスを除き、制御文字・不可視の書式文字を取り、255 文字以内にする。 */
export function sanitizeFileName(raw: string | undefined): string {
  const base = (raw ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  const clipped = Array.from(cleaned).slice(0, FILE_NAME_MAX).join('');
  return clipped === '' ? NO_FILE_NAME : clipped;
}

/**
 * 保存した対応づけ → 名前をキーにした表。保存の形は [名前, 利用者 ID|null] の組の配列
 * （JSON のオブジェクトにすると、Prisma が `__proto__` というキーを黙って落とすため。SEC-099）。
 * `Object.fromEntries` は `__proto__` も自分のプロパティとして作る。
 */
const importMapOf = (rec: CsvImportRecord): AssigneeMapping =>
  Array.isArray(rec.mapping)
    ? Object.fromEntries(rec.mapping as unknown as [string, string | null][])
    : {};

const summaryOf = (rec: CsvImportRecord): StoredSummary => rec.summary as unknown as StoredSummary;

/** 同じ内容のファイルを確定した記録があるか（監査ログのハッシュで判定。API #59）。 */
async function wasCommittedBefore(db: Db, sha256: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ found: number }[]>`
    SELECT 1 AS found FROM audit_logs
     WHERE action = 'csv.import.commit' AND result = 'success' AND detail->>'fileSha256' = ${sha256}
     LIMIT 1`;
  return rows.length > 0;
}

/** 検査に使う参照データを読む。 */
async function loadRefs(db: Db): Promise<ValidationRefs> {
  const [statuses, categories, projects, users] = await Promise.all([
    db.status.findMany({
      where: { deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { name: true },
    }),
    db.category.findMany({ where: { deletedAt: null }, select: { name: true } }),
    db.project.findMany({
      select: {
        id: true,
        name: true,
        isArchived: true,
        category: { select: { name: true } },
        processes: { where: { deletedAt: null }, select: { name: true } },
      },
    }),
    db.user.findMany({
      where: { isActive: true, anonymizedAt: null },
      select: { id: true, displayName: true },
    }),
  ]);
  return {
    statusNames: statuses.map((s) => s.name),
    categoryNames: new Set(categories.map((c) => c.name)),
    projects: new Map(
      projects.map((p) => [
        p.name,
        {
          id: p.id,
          categoryName: p.category.name,
          isArchived: p.isArchived,
          processNames: new Set(p.processes.map((x) => x.name)),
        },
      ]),
    ),
    users: new Map(
      users.map((u) => [
        u.displayName.normalize('NFKC').trim(),
        { id: u.id, displayName: u.displayName },
      ]),
    ),
  };
}

export function registerCsvImportRoutes(app: FastifyInstance, s: AuthServices): void {
  // multipart は取り込みのルートだけに入れる（ほかの API の本文は JSON のみ。API 2.1）。
  void app.register(async (scope) => {
    await scope.register(multipart, {
      limits: {
        fileSize: CSV_LIMITS.maxBytes,
        files: 1,
        fields: 2,
        parts: 3,
        fieldSize: 1_024,
        headerPairs: 50,
      },
    });
    registerRoutes(scope, s);
  });
}

function registerRoutes(app: FastifyInstance, s: AuthServices): void {
  const { config, prisma, logger } = s;
  const auditCtx = (req: FastifyRequest): AuditContext => auditContextOf(req, config.auditLogIp);
  /** 検査の最中の利用者（同じ利用者の検査を同時に 1 件に絞る。CPU を使うため）。 */
  const validating = new Set<string>();

  // ---------- 共通の部品 ----------

  /** 作った本人の取り込み。他人のもの・存在しないもの・UUID でないものは 404（存在を伏せる）。 */
  async function loadOwned(db: Db, auth: AuthContext, id: string): Promise<CsvImportRecord> {
    const rec = await db.csvImport.findFirst({ where: { id, createdById: auth.user.id } });
    if (rec === null) throw new AppError('NOT_FOUND');
    return rec;
  }

  /** 更新・確定できる状態か：確定済み → 409 IMPORT_ALREADY_COMMITTED、破棄済み・期限切れ → 409 IMPORT_EXPIRED。 */
  function assertOpen(rec: CsvImportRecord, now: Date): void {
    if (rec.status === 'committed') throw new AppError('IMPORT_ALREADY_COMMITTED');
    if (rec.status === 'discarded' || rec.expiresAt.getTime() <= now.getTime()) {
      throw new AppError('IMPORT_EXPIRED');
    }
  }

  async function loadRows(db: Db, importId: string) {
    const rows = await db.csvImportRow.findMany({
      where: { importId },
      orderBy: { rowNo: 'asc' },
    });
    return rows.map((r) => ({
      rowNo: r.rowNo,
      sourceNo: r.sourceNo,
      data: r.data as unknown as ImportRowData,
    }));
  }

  /** 確認画面の内容。`membersToAdd` は今の状態（メンバー・対応づけ）から毎回計算する。 */
  async function toSummary(db: Db, rec: CsvImportRecord): Promise<ImportSummary> {
    const stored = summaryOf(rec);
    const mapping = importMapOf(rec);
    let membersToAdd: ImportSummary['membersToAdd'] = [];
    if (rec.status === 'validated') {
      const mappedIds = [...new Set(Object.values(mapping).filter((v): v is string => v !== null))];
      const mappedUsers =
        mappedIds.length === 0
          ? []
          : await db.user.findMany({
              where: { id: { in: mappedIds } },
              select: { id: true, displayName: true },
            });
      const nameOf = new Map(mappedUsers.map((u) => [u.id, u.displayName] as const));
      const newNames = new Set(stored.newProjects.map((x) => x.name));
      const candidates = memberCandidates(
        stored,
        mapping,
        (id) => nameOf.get(id),
        rec.createdById,
        newNames,
      );
      // 新しいプロジェクトの検査の後に同名のプロジェクトができた場合などは、確定のときに IMPORT_STALE になる。
      const existingIdByName = new Map(stored.existingProjects.map((x) => [x.name, x.id] as const));
      const projectIds = [
        ...new Set(candidates.flatMap((c) => existingIdByName.get(c.projectName) ?? [])),
      ];
      const members =
        projectIds.length === 0
          ? []
          : await db.projectMember.findMany({
              where: {
                projectId: { in: projectIds },
                userId: { in: [...new Set(candidates.map((c) => c.userId))] },
                deletedAt: null,
              },
              select: { projectId: true, userId: true },
            });
      const present = new Set(members.map((m) => `${m.projectId}\u0000${m.userId}`));
      membersToAdd = candidates.filter((c) => {
        const pid = existingIdByName.get(c.projectName);
        return pid === undefined || !present.has(`${pid}\u0000${c.userId}`);
      });
    }
    const result = rec.result as ImportSummary['result'] | null;
    const allWarnings = rec.warnings as unknown as ImportWarning[];
    const omitted = allWarnings.find((w) => w.code === UNKNOWN_COLUMNS_OMITTED)?.count ?? 0;
    return {
      id: rec.id,
      version: rec.version,
      status: rec.status,
      fileName: rec.fileName,
      encoding: rec.encoding as ImportSummary['encoding'],
      totalRows: rec.totalRows,
      excludedExampleRows: rec.excludedExampleRows,
      unknownColumns: rec.unknownColumns as string[],
      unknownColumnCount: (rec.unknownColumns as string[]).length + omitted,
      newProjects: stored.newProjects,
      newCategories: stored.newCategories,
      newProcesses: stored.newProcesses,
      existingProjects: stored.existingProjects,
      unmatchedAssignees: stored.unmatchedAssignees.map((u) => ({
        sourceName: u.sourceName,
        plannedRowCount: u.plannedRowCount,
        actualRowCount: u.actualRowCount,
        ...(Object.hasOwn(mapping, u.sourceName)
          ? { mapping: { userId: mapping[u.sourceName] ?? null } }
          : {}),
      })),
      membersToAdd,
      warnings: allWarnings.filter((w) => w.code !== UNKNOWN_COLUMNS_OMITTED),
      expiresAt: toJstIso(rec.expiresAt),
      ...(result === null ? {} : { result }),
    };
  }

  /** アップロードの本文（multipart）から、ファイルを 1 つだけ読む。 */
  async function readUpload(req: FastifyRequest): Promise<{ fileName: string; bytes: Buffer }> {
    if (!req.isMultipart()) throw new AppError('UNSUPPORTED_MEDIA_TYPE');
    let file: { fileName: string; bytes: Buffer } | null = null;
    try {
      for await (const part of req.parts()) {
        if (part.type !== 'file') continue; // ほかの項目は使わない（読み捨てる）
        if (part.fieldname !== 'file' || file !== null) {
          throw new AppError('VALIDATION_FAILED', {
            detail: '1 件の項目を確認してください。',
            errors: [fieldError(part.fieldname, 'UNKNOWN_FIELD')],
          });
        }
        const bytes = await part.toBuffer();
        if (part.file.truncated) throw new AppError('FILE_TOO_LARGE');
        file = { fileName: sanitizeFileName(part.filename), bytes };
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
      if (code === 'FST_REQ_FILE_TOO_LARGE') throw new AppError('FILE_TOO_LARGE', { cause: err });
      throw new AppError('MALFORMED_REQUEST', { cause: err });
    }
    if (file === null) {
      throw new AppError('VALIDATION_FAILED', {
        detail: '1 件の項目を確認してください。',
        errors: [fieldError('file', 'REQUIRED')],
      });
    }
    return file;
  }

  // ---------- #59 POST /csv-imports ----------
  app.post('/csv-imports', { config: { policy: policyFor(59) } }, async (req, reply) => {
    const auth = authOf(req);
    const ctx = auditCtx(req);
    if (validating.has(auth.user.id)) {
      throw new AppError('RATE_LIMITED', { retryAfterSeconds: 1 });
    }
    validating.add(auth.user.id);
    try {
      const upload = await readUpload(req);
      const sha256 = createHash('sha256').update(upload.bytes).digest('hex');
      const refs = await loadRefs(prisma);
      // CPU を使う検査は作業用スレッドで動かす（10 秒で強制的に止める。メインのイベントループを止めない。SEC-097）。
      const result = await validateCsvInWorker(upload.bytes, refs);

      if (!result.ok) {
        await writeAudit(prisma, ctx, {
          action: 'csv.import.validate',
          result: 'failure',
          actorUserId: auth.user.id,
          targetType: 'csv_import',
          reasonCode: 'CSV_VALIDATION_FAILED',
          detail: {
            fileName: upload.fileName,
            fileSha256: sha256,
            errorCount: result.totalErrors,
            codes: result.codeCounts,
          },
        });
        throw new AppError('CSV_VALIDATION_FAILED', {
          detail:
            result.totalErrors > result.errors.length
              ? `${result.totalErrors} 件の誤りがあります（先頭の ${result.errors.length} 件を表示）。直して、もう一度アップロードしてください。`
              : `${result.totalErrors} 件の誤りがあります。直して、もう一度アップロードしてください。`,
          errors: result.errors,
          extensions: {
            errorCount: result.totalErrors,
            errorsTruncated: result.totalErrors > result.errors.length,
          },
        });
      }

      const warnings: ImportWarning[] = [...result.warnings];
      const omittedColumns = result.unknownColumnCount - result.unknownColumns.length;
      if (omittedColumns > 0) {
        warnings.push({
          code: UNKNOWN_COLUMNS_OMITTED,
          message: `見出し行の知らない列のうち ${omittedColumns} 件は表示していません`,
          count: omittedColumns,
        });
      }
      if (await wasCommittedBefore(prisma, sha256)) {
        warnings.unshift({
          code: 'DUPLICATE_FILE',
          message:
            '同じ内容のファイルを、以前に取り込んでいます。重複して登録されないか確認してください',
        });
      }

      const now = s.now();
      const importId = randomUUID();
      const rec = await prisma.$transaction(
        async (tx) => {
          const created = await tx.csvImport.create({
            data: {
              id: importId,
              createdById: auth.user.id,
              fileName: upload.fileName,
              fileSha256: sha256,
              encoding: result.encoding,
              totalRows: result.rows.length,
              excludedExampleRows: result.excludedExampleRows,
              unknownColumns: result.unknownColumns,
              summary: result.summary as unknown as Prisma.InputJsonValue,
              warnings: warnings,
              createdAt: now,
              updatedAt: now,
              expiresAt: new Date(now.getTime() + CSV_LIMITS.retentionHours * 3_600_000),
            },
          });
          for (let i = 0; i < result.rows.length; i += ROW_INSERT_CHUNK) {
            await tx.csvImportRow.createMany({
              data: result.rows.slice(i, i + ROW_INSERT_CHUNK).map((r) => ({
                importId,
                rowNo: r.rowNo,
                sourceNo:
                  r.sourceNo === null
                    ? null
                    : Array.from(r.sourceNo).slice(0, SOURCE_NO_MAX).join(''),
                data: r.data as unknown as Prisma.InputJsonValue,
              })),
            });
          }
          await writeAudit(tx, ctx, {
            action: 'csv.import.validate',
            result: 'success',
            actorUserId: auth.user.id,
            targetType: 'csv_import',
            targetId: importId,
            detail: {
              fileName: upload.fileName,
              fileSha256: sha256,
              totalRows: result.rows.length,
              excludedExampleRows: result.excludedExampleRows,
              encoding: result.encoding,
            },
          });
          return created;
        },
        { timeout: 30_000, maxWait: 5_000 },
      );
      return reply.code(201).send(await toSummary(prisma, rec));
    } finally {
      validating.delete(auth.user.id);
    }
  });

  // ---------- #60 GET /csv-imports/{id} ----------
  app.get('/csv-imports/:id', { config: { policy: policyFor(60) } }, async (req) => {
    const auth = authOf(req);
    const rec = await loadOwned(prisma, auth, uuidParam(req, 'id'));
    // 確定済みは status: committed と結果を返す（確定の応答を取りこぼした画面が結果を読める）。
    if (rec.status !== 'committed') assertOpen(rec, s.now());
    return toSummary(prisma, rec);
  });

  // ---------- #61 PUT /csv-imports/{id}/assignee-mapping ----------
  app.put(
    '/csv-imports/:id/assignee-mapping',
    { config: { policy: policyFor(61) } },
    async (req) => {
      const auth = authOf(req);
      const id = uuidParam(req, 'id');
      const now = s.now();
      const rec = await loadOwned(prisma, auth, id);
      assertOpen(rec, now);
      const body = parseInput(assigneeMappingRequestSchema, req.body ?? {});
      if (rec.version !== body.version) throw await conflictOf(prisma, rec);

      // 対応づけの検査：未知の名前・重複・使えない利用者は 400（項目つき）。
      const stored = summaryOf(rec);
      const known = new Set(stored.unmatchedAssignees.map((u) => u.sourceName));
      const errors: FieldError[] = [];
      // 名前をキーにするので Map で持つ（普通のオブジェクトに `__proto__` を代入するとプロトタイプの設定になる。SEC-099）。
      const mapping = new Map<string, string | null>();
      const userIds = [
        ...new Set(body.mappings.flatMap((m) => (m.userId === null ? [] : [m.userId]))),
      ];
      const found = await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, isActive: true, anonymizedAt: true },
      });
      const userById = new Map(found.map((u) => [u.id, u] as const));
      body.mappings.forEach((m, i) => {
        if (!known.has(m.sourceName)) {
          errors.push(fieldError(`mappings[${i}].sourceName`, 'INVALID_REFERENCE'));
          return;
        }
        if (mapping.has(m.sourceName)) {
          errors.push(fieldError(`mappings[${i}].sourceName`, 'DUPLICATE'));
          return;
        }
        if (m.userId !== null) {
          const u = userById.get(m.userId);
          if (u === undefined) {
            errors.push(fieldError(`mappings[${i}].userId`, 'INVALID_REFERENCE'));
            return;
          }
          if (!u.isActive || u.anonymizedAt !== null) {
            errors.push(fieldError(`mappings[${i}].userId`, 'USER_INACTIVE'));
            return;
          }
        }
        mapping.set(m.sourceName, m.userId);
      });
      if (errors.length > 0) {
        throw new AppError('VALIDATION_FAILED', {
          detail: `${errors.length} 件の項目を確認してください。`,
          errors,
        });
      }

      // 「未設定」にしてメモが上限を超える行があれば、切り捨てずに断る（REQ-050）。
      // 保存の形（JSON）へ。`Object.fromEntries` は `__proto__` も自分のプロパティとして作る。
      const mappingJson: AssigneeMapping = Object.fromEntries(mapping);
      const overflow = memoOverflowErrors(await loadRows(prisma, id), mappingJson);
      if (overflow.length > 0) throw overflowError(overflow);

      const updated = await prisma.csvImport.updateMany({
        where: { id, createdById: auth.user.id, status: 'validated', version: body.version },
        data: {
          mapping: [...mapping.entries()],
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      if (updated.count === 0) {
        // 読んでから更新するまでの間に、別の操作（確定・破棄・別の更新）があった。
        const latest = await loadOwned(prisma, auth, id);
        assertOpen(latest, now);
        throw await conflictOf(prisma, latest);
      }
      return toSummary(prisma, await loadOwned(prisma, auth, id));
    },
  );

  async function conflictOf(db: Db, rec: CsvImportRecord): Promise<AppError> {
    return versionConflictError({
      resource: 'csv_import',
      id: rec.id,
      deleted: false,
      currentVersion: rec.version,
      updatedBy: null,
      updatedAt: rec.updatedAt,
      current: await toSummary(db, rec),
    });
  }

  function overflowError(errors: CsvRowError[]): AppError {
    return new AppError('IMPORT_MEMO_OVERFLOW', {
      detail: `${errors.length} 行でメモが上限を超えます。登録ユーザーを選ぶか、CSV を直して再度アップロードしてください。`,
      errors,
    });
  }

  // ---------- #62 POST /csv-imports/{id}/commit ----------
  app.post('/csv-imports/:id/commit', { config: { policy: policyFor(62) } }, async (req) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const ctx = auditCtx(req);
    try {
      return await commitImport(req, auth, id, ctx);
    } catch (err) {
      // 失敗も、原因の種類によらず 1 か所で記録する（NFR-012。RV5-007・SEC-102）。`AppError` 以外（文のタイムアウト 57014・
      // DB の切断など）は reasonCode を INTERNAL にする。記録できなくても、元のエラーを返す。
      await writeAudit(prisma, ctx, {
        action: 'csv.import.commit',
        result: 'failure',
        actorUserId: auth.user.id,
        targetType: 'csv_import',
        targetId: id,
        reasonCode: err instanceof AppError ? err.code : 'INTERNAL',
      }).catch((auditErr: unknown) => {
        logger.warn({ err: auditErr, requestId: req.id }, 'csv.import.commit failure audit failed');
      });
      throw err;
    }
  });

  async function commitImport(
    req: FastifyRequest,
    auth: AuthContext,
    id: string,
    ctx: AuditContext,
  ): Promise<CommitImportResponse> {
    const input = deferInput(commitImportRequestSchema, req.body ?? {});
    const now = s.now();
    const rec = await loadOwned(prisma, auth, id);
    assertOpen(rec, now);
    const body = input();
    if (rec.version !== body.version) throw await conflictOf(prisma, rec);

    // ロックの外で済ませる（入力に比例する計算・読み取り）：行・対応づけの確認。
    const stored = summaryOf(rec);
    const mapping = importMapOf(rec);
    const missing = unmappedNames(stored, mapping);
    if (missing.length > 0) {
      throw new AppError('IMPORT_MAPPING_INCOMPLETE', {
        detail: `${missing.length} 件の担当者名の対応づけが済んでいません。`,
        errors: missing.map<CsvRowError>((name) => ({
          row: null,
          no: null,
          field: `担当者「${name}」`,
          value: name,
          code: 'IMPORT_MAPPING_INCOMPLETE',
          message: `担当者「${name}」の対応づけが済んでいません（登録ユーザーを選ぶか、未設定にしてください）`,
        })),
      });
    }
    const rows = await loadRows(prisma, id);
    const overflow = memoOverflowErrors(rows, mapping);
    if (overflow.length > 0) throw overflowError(overflow);

    // 全体で 1 本：`csv-commit` の書き込みトランザクションは、書き込みのロックより前に専用の advisory lock を取る。
    // 取れなければ待たずに 409 IMPORT_IN_PROGRESS（別のタスクで確定中の場合も同じ。RV5-004）。
    const result = await s.writeTx(
      async (tx) => {
        await assertActorStillAdmin(tx, auth);
        // 二重確定の防止：検査済みで、版が合い、期限内のものだけを「確定」にする（条件付き更新）。
        const claimed = await tx.csvImport.updateMany({
          where: {
            id,
            createdById: auth.user.id,
            status: 'validated',
            version: body.version,
            expiresAt: { gt: now },
          },
          data: {
            status: 'committed',
            committedAt: now,
            version: { increment: 1 },
            updatedAt: now,
          },
        });
        if (claimed.count === 0) {
          const latest = await tx.csvImport.findFirst({
            where: { id, createdById: auth.user.id },
          });
          if (latest === null) throw new AppError('NOT_FOUND');
          assertOpen(latest, now);
          throw await conflictOf(tx, latest);
        }
        const committed = await commitImportRows(tx, {
          importId: id,
          fileName: rec.fileName,
          fileSha256: rec.fileSha256,
          importerId: auth.user.id,
          now,
          rows,
          summary: stored,
          mapping,
          excludedExampleRows: rec.excludedExampleRows,
          audit: ctx,
        });
        await tx.csvImport.update({ where: { id }, data: { result: committed } });
        await tx.csvImportRow.deleteMany({ where: { importId: id } });
        return committed;
      },
      { kind: 'csv-commit' },
    );
    return { importId: id, status: 'committed', ...result };
  }

  // ---------- #63 DELETE /csv-imports/{id} ----------
  app.delete('/csv-imports/:id', { config: { policy: policyFor(63) } }, async (req, reply) => {
    const auth = authOf(req);
    const id = uuidParam(req, 'id');
    const rec = await loadOwned(prisma, auth, id);
    if (rec.status === 'committed') throw new AppError('IMPORT_ALREADY_COMMITTED');
    if (rec.status === 'validated') {
      await prisma.$transaction(async (tx) => {
        // 確定との競合：検査済みのものだけを破棄にする（先に確定されたら何もしない）。
        const changed = await tx.csvImport.updateMany({
          where: { id, createdById: auth.user.id, status: 'validated' },
          data: { status: 'discarded', version: { increment: 1 }, updatedAt: s.now() },
        });
        if (changed.count > 0) await tx.csvImportRow.deleteMany({ where: { importId: id } });
      });
      const latest = await loadOwned(prisma, auth, id);
      if (latest.status === 'committed') throw new AppError('IMPORT_ALREADY_COMMITTED');
    }
    return reply.code(204).send();
  });
}
