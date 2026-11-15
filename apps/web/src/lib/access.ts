import { accessOf, type PermissionId } from '@app/shared';
import type { Role } from '../shared';

/**
 * 画面の出し分け用：権限表（API 2.8）で、そのロールに操作が開かれているか（○・○(M) なら true）。
 * ロールを直接比べず、表の番号で参照する（RV2-013）。判定の本体はサーバー。
 */
export function can(role: Role | undefined, id: PermissionId): boolean {
  return role !== undefined && accessOf(id, role) !== 'deny';
}
