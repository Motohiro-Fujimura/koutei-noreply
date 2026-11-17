/**
 * CSV 取り込みの確定（API 4.10 #62。DES-063）。呼び出し側の書き込みトランザクション（`kind: 'csv-commit'`。
 * 最初に直列化のロックを取り済み）の中で、全体を 1 回で書く。途中で失敗したら全体が取り消される（全件か 0 件）。
 *
 * 順序：検査後の変更の再確認（状態名・プロジェクト・区分・利用者）→ 区分 → プロジェクト（取り込んだ管理者をメンバーに）
 *   → 対応づけで増えるメンバー → 工程 → タスク（一括 INSERT。ファイルの行の順＝`seq` の順。状態ごとの列の末尾へ）
 *   → 変更履歴（タスク 1 件につき `import` 1 行・工程の作成も）→ 監査ログ。
 * 検査後に状態が変わっていたら IMPORT_STALE（0 件）。完了扱いの状態でも進捗率 100 の自動設定はしない（API #62）。
 */
import { randomUUID } from 'node:crypto';
import { fromDateOnly, type ImportCommitResult } from '@app/shared';
import { AppError } from '../http/app-error.js';
import type { Prisma } from '../db/client.js';
import { newBatchId, recordHistory, type HistoryRow } from '../db/change-history.js';
import { writeAudit, type AuditContext } from '../auth/audit.js';
import { memberCandidates, memoWithOrigin, type AssigneeMapping } from '../csv/import-model.js';
import { normalizeAssigneeName, type ImportRowData, type StoredSummary } from '../csv/validate.js';
import { keysAtEnd } from './task-placement.js';

/** 1 回の INSERT の行数（Prisma のバインド変数の上限 32,767 を、列数 16 前後でも超えない大きさ）。 */
const INSERT_CHUNK = 1_000;
const KEY_SEPARATOR: string = '\u0000';

export interface CommitInput {
  importId: string;
  fileName: string;
  fileSha256: string;
  importerId: string;
  now: Date;
  rows: readonly { rowNo: number; sourceNo: string | null; data: ImportRowData }[];
  summary: StoredSummary;
  mapping: AssigneeMapping;
  excludedExampleRows: number;
  audit: AuditContext;
}

const stale = (): AppError => new AppError('IMPORT_STALE');

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export async function commitImportRows(
  tx: Prisma.TransactionClient,
  p: CommitInput,
): Promise<ImportCommitResult> {
  const { rows, summary, mapping } = p;
  const distinct = <T>(values: Iterable<T>): T[] => [...new Set(values)];

  // ---- 検査後の変更の再確認（状態名・区分・プロジェクト・利用者。食い違えば 0 件） ----
  const statuses = await tx.status.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true },
  });
  const statusIdByName = new Map(statuses.map((s) => [s.name, s.id] as const));
  for (const name of distinct(rows.map((r) => r.data.status))) {
    if (!statusIdByName.has(name)) throw stale();
  }

  const categories = await tx.category.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true, sortOrder: true },
  });
  const categoryIdByName = new Map(categories.map((c) => [c.name, c.id] as const));

  const newProjectNames = new Set(summary.newProjects.map((x) => x.name));
  const projectNames = distinct(rows.map((r) => r.data.project));
  const existingProjects = await tx.project.findMany({
    where: { name: { in: projectNames } },
    select: { id: true, name: true, isArchived: true, category: { select: { name: true } } },
  });
  const existingByName = new Map(existingProjects.map((x) => [x.name, x] as const));
  for (const r of rows) {
    const found = existingByName.get(r.data.project);
    if (newProjectNames.has(r.data.project)) {
      if (found !== undefined) throw stale(); // 検査の後に同名のプロジェクトができた
    } else if (found === undefined || found.isArchived || found.category.name !== r.data.category) {
      throw stale(); // 検査の後に消えた・アーカイブされた・区分が変わった
    }
  }

  // 担当者：検査で一致しなかった名前は対応づけの結果、一致した名前は今も有効な利用者に一致すること。
  const users = await tx.user.findMany({
    where: { isActive: true, anonymizedAt: null },
    select: { id: true, displayName: true },
  });
  const userById = new Map(users.map((u) => [u.id, u] as const));
  /** 検査で一致しなかった名前（正規化後）。対応づけ（mapping）の鍵もこの形（RV5-016）。 */
  const unmatched = new Set(summary.unmatchedAssignees.map((u) => u.sourceName));
  /** 検査で一致した名前（正規化後）→ そのときの利用者 ID。名前で引き直さず、この ID を使う（RV5-005）。 */
  const matchedUserId = new Map(summary.matchedAssignees.map((m) => [m.normalizedName, m.userId]));
  const assigneeId = (name: string | null): string | null => {
    if (name === null) return null;
    const key = normalizeAssigneeName(name);
    if (unmatched.has(key)) {
      const mapped = Object.hasOwn(mapping, key) ? mapping[key] : undefined;
      if (mapped === undefined) throw new AppError('IMPORT_MAPPING_INCOMPLETE');
      if (mapped === null) return null;
      if (!userById.has(mapped)) throw stale(); // 対応づけの後に無効化・匿名化された
      return mapped;
    }
    // 検査の後に表示名が入れ替わった（A を別名に、B を A の旧名に、など）ときは、別の人にならないよう全体を取り消す。
    const id = matchedUserId.get(key);
    const u = id === undefined ? undefined : userById.get(id);
    if (id === undefined || u === undefined || normalizeAssigneeName(u.displayName) !== key) {
      throw stale();
    }
    return id;
  };

  // ---- 区分（なければ追加。名前が同じ有効な区分があれば使う） ----
  let createdCategories = 0;
  let nextCategoryOrder = categories.reduce((m, c) => Math.max(m, c.sortOrder), 0) + 1;
  for (const name of summary.newCategories) {
    if (categoryIdByName.has(name)) continue;
    const c = await tx.category.create({
      data: { name, sortOrder: nextCategoryOrder, updatedById: p.importerId },
      select: { id: true },
    });
    nextCategoryOrder += 1;
    categoryIdByName.set(name, c.id);
    createdCategories += 1;
  }

  // ---- プロジェクト（なければ作成。取り込んだ管理者をメンバーにする。REQ-052） ----
  const projectIdByName = new Map(existingProjects.map((x) => [x.name, x.id] as const));
  const toCreate = summary.newProjects.filter((x) => !projectIdByName.has(x.name));
  const createdProjects: { id: string; name: string }[] = [];
  for (const batch of chunksOf(toCreate, INSERT_CHUNK)) {
    const created = await tx.project.createManyAndReturn({
      data: batch.map((x) => {
        const categoryId = categoryIdByName.get(x.categoryName);
        if (categoryId === undefined) throw stale();
        return { name: x.name, categoryId, updatedById: p.importerId };
      }),
      select: { id: true, name: true },
    });
    createdProjects.push(...created);
  }
  for (const c of createdProjects) projectIdByName.set(c.name, c.id);
  for (const batch of chunksOf(createdProjects, INSERT_CHUNK)) {
    await tx.projectMember.createMany({
      data: batch.map((c) => ({
        projectId: c.id,
        userId: p.importerId,
        addedAt: p.now,
        addedById: p.importerId,
      })),
    });
  }

  // ---- 対応づけで増えるメンバー（確認画面の membersToAdd。除外済みの行は戻す。B-39 と同じ） ----
  const candidates = memberCandidates(
    summary,
    mapping,
    (id) => userById.get(id)?.displayName,
    p.importerId,
    new Set(createdProjects.map((c) => c.name)),
  );
  let addedMembers = 0;
  const addedMemberAudits: { projectId: string; userId: string }[] = [];
  if (candidates.length > 0) {
    const projectIds = distinct(candidates.map((c) => projectIdByName.get(c.projectName) ?? ''));
    const present = await tx.projectMember.findMany({
      where: {
        projectId: { in: projectIds },
        userId: { in: distinct(candidates.map((c) => c.userId)) },
      },
      select: { projectId: true, userId: true, deletedAt: true },
    });
    const presentKey = new Map(
      present.map((m) => [`${m.projectId}${KEY_SEPARATOR}${m.userId}`, m.deletedAt] as const),
    );
    for (const c of candidates) {
      const projectId = projectIdByName.get(c.projectName);
      if (projectId === undefined) throw stale();
      const key = `${projectId}${KEY_SEPARATOR}${c.userId}`;
      const deletedAt = presentKey.get(key);
      if (presentKey.has(key) && deletedAt === null) continue; // すでにメンバー
      if (presentKey.has(key)) {
        await tx.projectMember.update({
          where: { projectId_userId: { projectId, userId: c.userId } },
          data: { deletedAt: null, addedAt: p.now, addedById: p.importerId },
        });
      } else {
        await tx.projectMember.create({
          data: { projectId, userId: c.userId, addedAt: p.now, addedById: p.importerId },
        });
      }
      addedMembers += 1;
      addedMemberAudits.push({ projectId, userId: c.userId });
    }
  }

  // ---- 工程（なければそのプロジェクトに作る） ----
  const processKey = (project: string, process: string): string =>
    `${project}${KEY_SEPARATOR}${process}`;
  const neededProcesses = distinct(
    rows.flatMap((r) =>
      r.data.process === null ? [] : [processKey(r.data.project, r.data.process)],
    ),
  );
  const existingProcessProjectIds = existingProjects.map((x) => x.id);
  const processRows =
    existingProcessProjectIds.length === 0
      ? []
      : await tx.process.findMany({
          where: { projectId: { in: existingProcessProjectIds }, deletedAt: null },
          select: { id: true, projectId: true, name: true, sortOrder: true },
        });
  const nameByProjectId = new Map([...projectIdByName].map(([n, id]) => [id, n] as const));
  const processIdByKey = new Map<string, string>();
  const nextProcessOrder = new Map<string, number>();
  for (const pr of processRows) {
    const projectName = nameByProjectId.get(pr.projectId);
    if (projectName === undefined) continue;
    processIdByKey.set(processKey(projectName, pr.name), pr.id);
    nextProcessOrder.set(
      pr.projectId,
      Math.max(nextProcessOrder.get(pr.projectId) ?? 0, pr.sortOrder),
    );
  }
  const processesToCreate = neededProcesses.filter((k) => !processIdByKey.has(k));
  const createdProcesses: { id: string; projectId: string; name: string }[] = [];
  for (const batch of chunksOf(processesToCreate, INSERT_CHUNK)) {
    const created = await tx.process.createManyAndReturn({
      data: batch.map((k) => {
        const [projectName = '', name = ''] = k.split(KEY_SEPARATOR);
        const projectId = projectIdByName.get(projectName);
        if (projectId === undefined) throw stale();
        const order = (nextProcessOrder.get(projectId) ?? 0) + 1;
        nextProcessOrder.set(projectId, order);
        return { projectId, name, sortOrder: order, updatedById: p.importerId };
      }),
      select: { id: true, projectId: true, name: true },
    });
    createdProcesses.push(...created);
  }
  for (const pr of createdProcesses) {
    const projectName = nameByProjectId.get(pr.projectId);
    if (projectName !== undefined) processIdByKey.set(processKey(projectName, pr.name), pr.id);
  }

  // ---- タスク（ファイルの行の順に一括 INSERT。順序キーは状態ごとの列の末尾に、ファイルの順で） ----
  const ordered = [...rows].sort((a, b) => a.rowNo - b.rowNo);
  const countByStatus = new Map<string, number>();
  for (const r of ordered) {
    const id = statusIdByName.get(r.data.status) ?? '';
    countByStatus.set(id, (countByStatus.get(id) ?? 0) + 1);
  }
  const keysByStatus = new Map<string, string[]>();
  for (const [statusId, n] of countByStatus) {
    // 列の末尾にファイルの順で n 個。末尾のキーから作れなければ、列を振り直す（既存の `keyBetween` と同じ長さ・形式の規則。RV5-012）。
    keysByStatus.set(statusId, await keysAtEnd(tx, statusId, n));
  }
  const nextKeyIndex = new Map<string, number>();

  const taskData: Prisma.TaskCreateManyInput[] = [];
  const history: HistoryRow[] = [];
  for (const r of ordered) {
    const d = r.data;
    const projectId = projectIdByName.get(d.project);
    const statusId = statusIdByName.get(d.status);
    if (projectId === undefined || statusId === undefined) throw stale();
    const index = nextKeyIndex.get(statusId) ?? 0;
    nextKeyIndex.set(statusId, index + 1);
    const sortKey = keysByStatus.get(statusId)?.[index];
    if (sortKey === undefined) throw new Error('順序キーを作れませんでした');
    const id = randomUUID();
    taskData.push({
      id,
      projectId,
      processId:
        d.process === null ? null : (processIdByKey.get(processKey(d.project, d.process)) ?? null),
      name: d.name,
      statusId,
      plannedStartDate: d.plannedStartDate === null ? null : fromDateOnly(d.plannedStartDate),
      plannedEndDate: d.plannedEndDate === null ? null : fromDateOnly(d.plannedEndDate),
      plannedHours: d.plannedHours,
      actualHours: d.actualHours,
      plannedAssigneeId: assigneeId(d.plannedAssignee),
      actualAssigneeId: assigneeId(d.actualAssignee),
      actualStartAt: d.actualStartAt === null ? null : new Date(d.actualStartAt),
      actualEndAt: d.actualEndAt === null ? null : new Date(d.actualEndAt),
      progress: d.progress,
      memo: memoWithOrigin(d, mapping),
      sortKey,
      createdById: p.importerId,
      updatedById: p.importerId,
    });
    history.push({
      entityType: 'task',
      entityId: id,
      projectId,
      operation: 'import',
      newValue: d.name,
    });
  }
  for (const batch of chunksOf(taskData, INSERT_CHUNK)) {
    await tx.task.createMany({ data: batch });
  }

  // ---- 変更履歴（タスク 1 件につき 1 行。工程の作成も。同じ batch_id・import_id） ----
  for (const pr of createdProcesses) {
    history.push({
      entityType: 'process',
      entityId: pr.id,
      projectId: pr.projectId,
      operation: 'import',
      newValue: pr.name,
    });
  }
  await recordHistory(tx, {
    batchId: newBatchId(),
    actorId: p.importerId,
    rows: history,
    importId: p.importId,
  });

  // ---- 監査ログ（作成したプロジェクト・追加したメンバーは、個別の API と同じ action でも残す） ----
  for (const c of createdProjects) {
    await writeAudit(tx, p.audit, {
      action: 'project.create',
      result: 'success',
      actorUserId: p.importerId,
      targetType: 'project',
      targetId: c.id,
      detail: { source: 'csv_import', importId: p.importId },
    });
  }
  for (const m of addedMemberAudits) {
    await writeAudit(tx, p.audit, {
      action: 'project.member.add',
      result: 'success',
      actorUserId: p.importerId,
      targetType: 'project',
      targetId: m.projectId,
      detail: { userId: m.userId, source: 'csv_import', importId: p.importId },
    });
  }

  const result: ImportCommitResult = {
    created: {
      categories: createdCategories,
      projects: createdProjects.length,
      processes: createdProcesses.length,
      tasks: taskData.length,
    },
    addedMembers,
    excludedExampleRows: p.excludedExampleRows,
    createdProjects: createdProjects.map((c) => ({ id: c.id, name: c.name })),
  };
  await writeAudit(tx, p.audit, {
    action: 'csv.import.commit',
    result: 'success',
    actorUserId: p.importerId,
    targetType: 'csv_import',
    targetId: p.importId,
    detail: {
      importId: p.importId,
      fileName: p.fileName,
      fileSha256: p.fileSha256,
      created: result.created,
      addedMembers: result.addedMembers,
      excludedExampleRows: result.excludedExampleRows,
      // 名前は入れない（顧客名・個人名が入りうる。ID で `project.create` の監査とつなげる。SEC-101 ③）。
      createdProjectIds: result.createdProjects.map((c) => c.id),
      mappedAssignees: Object.keys(mapping).length,
    },
  });
  return result;
}
