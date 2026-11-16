import { AppError } from '../http/app-error.js';
import type { AuthContext, Db } from './sessions.js';

/**
 * 書き込みのトランザクションの最初に、実行者が今も有効な管理者であることを確かめ直す（RV1-007）。
 * ガードの判定はトランザクションの前のため、管理者どうしが同時に互いを降格・無効化すると、両方が通りうる。
 * 書き込みの直列化のロックの中で読み直すので、先に確定した側の結果が見える（後の要求は 403 になる）。
 * 管理者だけの書き込み（ユーザー管理・メンバーの変更・設定・お知らせなど）はすべてここを通す。
 */
export async function assertActorStillAdmin(db: Db, auth: AuthContext): Promise<void> {
  const actor = await db.user.findUnique({
    where: { id: auth.user.id },
    select: { role: true, isActive: true, anonymizedAt: true },
  });
  if (actor === null || actor.role !== 'admin' || !actor.isActive || actor.anonymizedAt !== null) {
    throw new AppError('FORBIDDEN');
  }
}

/**
 * 書き込みのトランザクションの最初に、実行者が今も書き込める利用者（有効で、担当者か管理者）かを確かめ直す。
 * タスクの登録・編集・移動は、管理者と担当者ができる（閲覧者は×）。ガードの判定の後に降格・無効化・匿名化が
 * 確定していれば、直列化のロックの中で読み直すので、後の要求は 403 になる（assertActorStillAdmin と同じ考え方）。
 */
export async function assertActorStillWriter(db: Db, auth: AuthContext): Promise<void> {
  const actor = await db.user.findUnique({
    where: { id: auth.user.id },
    select: { role: true, isActive: true, anonymizedAt: true },
  });
  if (actor === null || actor.role === 'viewer' || !actor.isActive || actor.anonymizedAt !== null) {
    throw new AppError('FORBIDDEN');
  }
}
