/**
 * 取得系 API（一覧・かんばん・ガント・ダッシュボード・変更履歴・変更確認）が共用する部品。
 *  - `readSnapshot`：同じ時点の読み取り専用トランザクション（REPEATABLE READ。書き込みの直列化のロックは取らない）
 *  - `assertProjectsAccessible`：絞り込みの `projectId` は、1つでも参照できなければ 404（存在を伏せる）
 *  - `readDueSoonDays`・`loadInOrder`
 */
import { SETTING_KEYS } from '@app/shared';
import { AppError } from '../http/app-error.js';
import type { PrismaClient } from '../db/client.js';
import type { AuthContext, Db } from '../auth/sessions.js';
import { parseDueSoonValue } from './settings.js';

/** 一度に Prisma へ渡す ID の数（バインド変数の上限に当たらないように分ける）。 */
export const ID_CHUNK = 2_000;

/**
 * 件数と行、状態と ID などが食い違わないよう、読み取りを同じ時点で行う（RV3-019）。
 * 変更番号（cursor）も、この中の最初の文で読む。
 */
export function readSnapshot<T>(prisma: PrismaClient, fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return fn(tx);
    },
    { isolationLevel: 'RepeatableRead', timeout: 30_000, maxWait: 5_000 },
  );
}

/** メンバーのプロジェクトだけを見せる条件（管理者は全部）。タスクの取得の権限の範囲と同じ規則。 */
export const isAdmin = (auth: AuthContext): boolean => auth.user.role === 'admin';

/** 絞り込みの `projectId`：1つでも参照できなければ 404（API 4.5。管理者は全部参照できる）。 */
export async function assertProjectsAccessible(
  db: Db,
  auth: AuthContext,
  ids: readonly string[] | undefined,
): Promise<void> {
  if (ids === undefined || ids.length === 0) return;
  const unique = [...new Set(ids)];
  const found = await db.project.count({
    where: {
      id: { in: unique },
      ...(isAdmin(auth) ? {} : { members: { some: { userId: auth.user.id, deletedAt: null } } }),
    },
  });
  if (found !== unique.length) throw new AppError('NOT_FOUND');
}

export async function readDueSoonDays(db: Db): Promise<number> {
  const row = await db.setting.findUnique({
    where: { key: SETTING_KEYS.dueSoonDays },
    select: { value: true },
  });
  if (row === null) throw new Error('settings.due_soon_days がありません');
  return parseDueSoonValue(row.value);
}

/** ID の列の順に読む（バインド変数の上限を避けて分けて読む）。`fetch` は、渡した ID の行を返す。 */
export async function loadInOrder<R extends { id: string }>(
  ids: readonly string[],
  fetch: (chunk: string[]) => Promise<R[]>,
): Promise<R[]> {
  const byId = new Map<string, R>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    for (const r of await fetch(ids.slice(i, i + ID_CHUNK))) byId.set(r.id, r);
  }
  return ids.flatMap((id) => {
    const r = byId.get(id);
    return r === undefined ? [] : [r];
  });
}
