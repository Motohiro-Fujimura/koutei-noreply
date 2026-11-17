/**
 * 取り込みの確認・確定の計算（純粋な関数）。担当者名の対応付け・移行元の担当者名のメモへの追記・追加するメンバー。
 *
 *  - 対応付け（mapping）：検査で登録ユーザーと一致しなかった名前（`unmatchedAssignees`）→ 利用者 ID または null（未設定）。
 *  - 「未設定」の行のメモには、改行区切りで `移行元の予定担当者：<名前>`・`移行元の実担当者：<名前>`（予定→実の順）を追記する
 *    （REQ-050）。追記後のメモが 2,000 文字を超えるときは切り捨てず、IMPORT_MEMO_OVERFLOW にする。
 *  - 一致した利用者（自動）・選んだ利用者がプロジェクトのメンバーでなければ追加の対象（P-5）。
 */
import {
  MAX_LENGTH,
  ORIGIN_ASSIGNEE_MEMO_PREFIX,
  codePointLength,
  type CsvRowError,
} from '@app/shared';
import { makeRowError } from './errors.js';
import { normalizeAssigneeName, type ImportRowData, type StoredSummary } from './validate.js';

/** 名前（`normalizeAssigneeName` をかけた形）→ 利用者の ID または null（未設定）。保存の形（csv_imports.mapping）。 */
export type AssigneeMapping = Readonly<Record<string, string | null>>;

/** 未設定の担当者名を、メモの末尾に足す行（予定→実の順）。 */
export function originMemoLines(row: ImportRowData, mapping: AssigneeMapping): string[] {
  const lines: string[] = [];
  const add = (name: string | null, prefix: string): void => {
    // 対応づけが「未設定（null）」の名前だけ。自動で一致した名前・登録ユーザーを選んだ名前は残さない。
    if (name === null) return;
    const key = normalizeAssigneeName(name);
    // 追記するのは、その行の元の名前（全角・半角の違いなどを、まとめた名前で上書きしない）。
    if (Object.hasOwn(mapping, key) && mapping[key] === null) lines.push(`${prefix}${name}`);
  };
  add(row.plannedAssignee, ORIGIN_ASSIGNEE_MEMO_PREFIX.planned);
  add(row.actualAssignee, ORIGIN_ASSIGNEE_MEMO_PREFIX.actual);
  return lines;
}

/** 登録するメモ（元のメモ＋移行元の担当者名の行）。足す行がなければ元のまま。 */
export function memoWithOrigin(row: ImportRowData, mapping: AssigneeMapping): string | null {
  const lines = originMemoLines(row, mapping);
  if (lines.length === 0) return row.memo;
  return row.memo === null ? lines.join('\n') : `${row.memo}\n${lines.join('\n')}`;
}

/** 追記後のメモが上限を超える行（IMPORT_MEMO_OVERFLOW の errors[]）。 */
export function memoOverflowErrors(
  rows: readonly { rowNo: number; sourceNo: string | null; data: ImportRowData }[],
  mapping: AssigneeMapping,
): CsvRowError[] {
  const errors: CsvRowError[] = [];
  for (const r of rows) {
    const memo = memoWithOrigin(r.data, mapping);
    if (memo === null) continue;
    const length = codePointLength(memo);
    if (length > MAX_LENGTH.memo) {
      errors.push(
        makeRowError({
          row: r.rowNo,
          no: r.sourceNo,
          field: 'メモ',
          value: null,
          code: 'IMPORT_MEMO_OVERFLOW',
          params: { length },
        }),
      );
    }
  }
  return errors;
}

/** まだ指定のない（対応づけがない）一致しない名前。 */
export function unmappedNames(summary: StoredSummary, mapping: AssigneeMapping): string[] {
  return summary.unmatchedAssignees
    .map((u) => u.sourceName)
    .filter((name) => !Object.hasOwn(mapping, name));
}

export interface MemberCandidate {
  userId: string;
  displayName: string;
  projectName: string;
}

/**
 * 担当者として使われる（利用者, プロジェクト）の組。自動で一致した利用者と、対応づけで選んだ利用者（null は含まない）。
 * 取り込みを実行する管理者は、新しいプロジェクトには必ずメンバーになるので、組に含めない。
 */
export function memberCandidates(
  summary: StoredSummary,
  mapping: AssigneeMapping,
  displayNameOf: (userId: string) => string | undefined,
  importerId: string,
  newProjectNames: ReadonlySet<string>,
): MemberCandidate[] {
  const seen = new Set<string>();
  const out: MemberCandidate[] = [];
  const add = (userId: string, displayName: string, projectName: string): void => {
    if (userId === importerId && newProjectNames.has(projectName)) return;
    const key = `${projectName}\u0000${userId}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ userId, displayName, projectName });
  };
  for (const m of summary.matchedAssignees) {
    for (const p of m.projectNames) add(m.userId, m.displayName, p);
  }
  for (const u of summary.unmatchedAssignees) {
    const mapped = Object.hasOwn(mapping, u.sourceName) ? mapping[u.sourceName] : undefined;
    if (mapped === undefined || mapped === null) continue;
    const name = displayNameOf(mapped);
    if (name === undefined) continue;
    for (const p of u.projectNames) add(mapped, name, p);
  }
  return out;
}
