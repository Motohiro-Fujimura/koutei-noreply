import { can } from '../../lib/access';
import type { Role } from '../../shared';

/** タスクの編集（登録・編集・移動。#34・#36・#37）と削除（#38）の出し分け。権限表（API 2.8）から判定する。判定の本体はサーバー。 */
export const canWriteTasks = (role: Role | undefined): boolean =>
  can(role, 34) && can(role, 36) && can(role, 37);
export const canDeleteTasks = (role: Role | undefined): boolean => can(role, 38);
