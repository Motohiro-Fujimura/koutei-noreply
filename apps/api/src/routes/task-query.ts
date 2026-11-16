/**
 * タスクの取得条件の組み立て（API 4.5 の共通の絞り込み。`buildTaskQuery`）。
 * 一覧・かんばん（このインクリメント）と、ガント・CSV 出力（後続）が同じ関数を使う（REQ-047：CSV が一覧と
 * 同じ条件・並び・行数になることの担保。API 9章-3）。
 *
 *  - 権限の範囲（管理者は全プロジェクト、担当者・閲覧者はメンバーのプロジェクト）は、利用者の条件より前に必ず付く。
 *  - 論理削除済みのタスクは常に除く（データ編 2.8）。
 *  - 期限の判定（`due`）は、共有の `dueState`（データ編 2.12 (3)）と同じ式を SQL で書く。`today` はサーバーが決めた日付。
 *  - 文字列の並べ替えは `COLLATE "ja-x-icu"` を明示する（DB の既定の照合順序に依存しない。B-14）。
 *  - 空（null）は昇順・降順とも常に末尾（REQ-023）。同順位は登録日時・ID で安定させる（API 2.3）。
 *  - SQL はタグ付きテンプレートでパラメータ化する。並べ替えの列は固定の一覧から選び、利用者の入力は埋め込まない。
 */
import {
  addDaysToDateOnly,
  ASSIGNEE_FILTER_NONE,
  type TaskSort,
  type TaskSortField,
  type UserRole,
} from '@app/shared';
import { Prisma } from '../generated/prisma/client.js';
import type { Db } from '../auth/sessions.js';

export interface TaskViewer {
  id: string;
  role: UserRole;
}

/** 絞り込み（`listTasksQuerySchema`・`kanbanQuerySchema` の出力から、並べ替え・ページを除いたもの）。 */
export interface TaskFilter {
  projectId?: readonly string[] | undefined;
  includeArchived: boolean;
  /** 利用者の ID（複数は OR）。`none` は「未設定」（RV3-006）。 */
  plannedAssigneeId?: readonly string[] | undefined;
  actualAssigneeId?: readonly string[] | undefined;
  mine: boolean;
  statusId?: readonly string[] | undefined;
  due?: 'overdue' | 'soon' | undefined;
  plannedEndFrom?: string | undefined;
  plannedEndTo?: string | undefined;
}

export interface TaskQuery {
  /** `FROM … WHERE …`（結合・権限・絞り込み）。 */
  from: Prisma.Sql;
  orderBy: Prisma.Sql;
}

const FROM = Prisma.sql`
  FROM tasks t
  JOIN projects p ON p.id = t.project_id
  JOIN categories c ON c.id = p.category_id
  JOIN statuses s ON s.id = t.status_id
  LEFT JOIN processes pr ON pr.id = t.process_id
  LEFT JOIN users pa ON pa.id = t.planned_assignee_id
  LEFT JOIN users aa ON aa.id = t.actual_assignee_id`;

/** 並べ替えに使う列の式（固定の一覧。利用者の入力は含まない）。 */
const SORT_EXPRESSIONS: Record<Exclude<TaskSortField, 'no'>, string> = {
  projectCategory: 'c.name COLLATE "ja-x-icu"',
  projectName: 'p.name COLLATE "ja-x-icu"',
  process: 'pr.name COLLATE "ja-x-icu"',
  name: 't.name COLLATE "ja-x-icu"',
  status: 's.sort_order',
  plannedStartDate: 't.planned_start_date',
  plannedEndDate: 't.planned_end_date',
  plannedHours: 't.planned_hours',
  plannedAssignee: 'pa.display_name COLLATE "ja-x-icu"',
  actualAssignee: 'aa.display_name COLLATE "ja-x-icu"',
  actualStartAt: 't.actual_start_at',
  actualEndAt: 't.actual_end_at',
  actualHours: 't.actual_hours',
  // どちらかが null なら null（SQL の演算が null を返す）。空は末尾。
  hoursVariance: '(t.actual_hours - t.planned_hours)',
  progress: 't.progress',
  updatedAt: 't.updated_at',
};

function orderBySql(sort: TaskSort | undefined): Prisma.Sql {
  const field = sort?.field ?? 'no';
  const dir = Prisma.raw(sort?.direction === 'desc' ? 'DESC' : 'ASC');
  if (field === 'no') {
    // 登録順（Excel の No.）は seq（0007。挿入のたびに増える一意の連番。RV4-005）。created_at は同時刻になりうるので使わない。
    return Prisma.sql`ORDER BY t.seq ${dir}`;
  }
  const expr = Prisma.raw(SORT_EXPRESSIONS[field]);
  return Prisma.sql`ORDER BY ${expr} ${dir} NULLS LAST, t.seq ASC`;
}

/**
 * 担当者の条件。ID は `= ANY(...)`、`none` は `IS NULL`、両方なら OR。値は uuid か `none` に検証済みで、
 * uuid はバインド変数で渡す（列名は固定の値だけ）。指定がない（空）なら条件なし。
 */
function assigneeCondition(
  column: Prisma.Sql,
  values: readonly string[] | undefined,
): Prisma.Sql | null {
  if (values === undefined || values.length === 0) return null;
  const ids = values.filter((v) => v !== ASSIGNEE_FILTER_NONE);
  const wantsNone = ids.length < values.length;
  const parts: Prisma.Sql[] = [];
  if (ids.length > 0) parts.push(Prisma.sql`${column} = ANY(${ids}::uuid[])`);
  if (wantsNone) parts.push(Prisma.sql`${column} IS NULL`);
  return Prisma.sql`(${Prisma.join(parts, ' OR ')})`;
}

export function buildTaskQuery(p: {
  filter: TaskFilter;
  sort?: TaskSort | undefined;
  viewer: TaskViewer;
  /** サーバーが決めた日本時間の日付（`yyyy-mm-dd`）。 */
  today: string;
  dueSoonDays: number;
  /** `projectId` を指定しても、アーカイブ中のプロジェクトのタスクを含めない（ダッシュボード。REQ-008）。 */
  alwaysExcludeArchived?: boolean;
}): TaskQuery {
  const { filter, viewer } = p;
  const conds: Prisma.Sql[] = [Prisma.sql`t.deleted_at IS NULL`];

  // 権限の範囲は条件より前に付ける（管理者以外は、有効なメンバーのプロジェクトだけ）。
  if (viewer.role !== 'admin') {
    conds.push(Prisma.sql`EXISTS (
      SELECT 1 FROM project_members pm
       WHERE pm.project_id = t.project_id AND pm.user_id = ${viewer.id}::uuid AND pm.deleted_at IS NULL)`);
  }

  const hasProjectFilter = filter.projectId !== undefined && filter.projectId.length > 0;
  if (hasProjectFilter) {
    conds.push(Prisma.sql`t.project_id = ANY(${[...(filter.projectId ?? [])]}::uuid[])`);
  }
  // projectId を指定しなければ、アーカイブ中のプロジェクトのタスクを含めない（指定したら返す）。
  if (p.alwaysExcludeArchived === true || (!hasProjectFilter && !filter.includeArchived)) {
    conds.push(Prisma.sql`NOT p.is_archived`);
  }

  const plannedAssignee = assigneeCondition(
    Prisma.raw('t.planned_assignee_id'),
    filter.plannedAssigneeId,
  );
  if (plannedAssignee !== null) conds.push(plannedAssignee);
  const actualAssignee = assigneeCondition(
    Prisma.raw('t.actual_assignee_id'),
    filter.actualAssigneeId,
  );
  if (actualAssignee !== null) conds.push(actualAssignee);
  if (filter.mine) {
    conds.push(
      Prisma.sql`(t.planned_assignee_id = ${viewer.id}::uuid OR t.actual_assignee_id = ${viewer.id}::uuid)`,
    );
  }
  if (filter.statusId !== undefined && filter.statusId.length > 0) {
    conds.push(Prisma.sql`t.status_id = ANY(${[...filter.statusId]}::uuid[])`);
  }
  if (filter.due === 'overdue') {
    conds.push(
      Prisma.sql`(t.planned_end_date IS NOT NULL AND t.planned_end_date < ${p.today}::date AND NOT s.is_done)`,
    );
  } else if (filter.due === 'soon') {
    const limit = addDaysToDateOnly(p.today, p.dueSoonDays);
    conds.push(
      Prisma.sql`(t.planned_end_date IS NOT NULL AND t.planned_end_date >= ${p.today}::date AND t.planned_end_date <= ${limit}::date AND NOT s.is_done)`,
    );
  }
  if (filter.plannedEndFrom !== undefined) {
    conds.push(Prisma.sql`t.planned_end_date >= ${filter.plannedEndFrom}::date`);
  }
  if (filter.plannedEndTo !== undefined) {
    conds.push(Prisma.sql`t.planned_end_date <= ${filter.plannedEndTo}::date`);
  }

  return {
    from: Prisma.sql`${FROM} WHERE ${Prisma.join(conds, ' AND ')}`,
    orderBy: orderBySql(p.sort),
  };
}

/** 条件に合う全件の数（`limit` に関わらず）。 */
export async function countTasks(db: Db, q: TaskQuery): Promise<number> {
  const rows = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n ${q.from}`;
  return Number(rows[0]?.n ?? 0n);
}

/** 並べ替え後の ID の列（ページ）。詳細な列は呼び出し側が Prisma で読み、この順に並べる。 */
export async function selectTaskIds(
  db: Db,
  q: TaskQuery,
  page: { limit: number; offset: number },
): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT t.id ${q.from} ${q.orderBy} LIMIT ${page.limit} OFFSET ${page.offset}`;
  return rows.map((r) => r.id);
}

/** かんばん用：全件を、列内の並び（`(sort_key, id)`）で。状態ごとの分割は呼び出し側。 */
export async function selectKanbanTaskIds(db: Db, q: TaskQuery): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT t.id ${q.from} ORDER BY t.sort_key COLLATE "C", t.id`;
  return rows.map((r) => r.id);
}

/** 並べ替え後の全件の ID（ダッシュボードの一覧。件数の上限は設けない。REQ-041）。 */
export async function selectAllTaskIds(db: Db, q: TaskQuery): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`SELECT t.id ${q.from} ${q.orderBy}`;
  return rows.map((r) => r.id);
}

/**
 * ガント用：全件を、プロジェクト → 工程の並び順（工程なしは各プロジェクトの末尾）→ 予定開始日（空は末尾）→
 * 予定終了日（空は末尾）→ 登録順（API 4.5 #42）。プロジェクト名は ja-x-icu（B-14）、同名でも ID で安定させる。
 */
export async function selectGanttTaskIds(db: Db, q: TaskQuery): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT t.id ${q.from}
    ORDER BY p.name COLLATE "ja-x-icu", p.id, pr.sort_order NULLS LAST, pr.id NULLS LAST,
             t.planned_start_date NULLS LAST, t.planned_end_date NULLS LAST, t.seq`;
  return rows.map((r) => r.id);
}

/** ダッシュボードの集計：プロジェクト × 状態ごとの件数と進捗率の合計（権限の範囲・絞り込みは `q` のまま）。 */
export async function aggregateByProjectStatus(
  db: Db,
  q: TaskQuery,
): Promise<{ projectId: string; statusId: string; count: number; progressSum: number }[]> {
  const rows = await db.$queryRaw<
    { project_id: string; status_id: string; n: bigint; sp: bigint }[]
  >`SELECT t.project_id, t.status_id, count(*) AS n, sum(t.progress) AS sp ${q.from}
    GROUP BY t.project_id, t.status_id`;
  return rows.map((r) => ({
    projectId: r.project_id,
    statusId: r.status_id,
    count: Number(r.n),
    progressSum: Number(r.sp),
  }));
}
