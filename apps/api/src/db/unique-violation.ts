/**
 * 一意制約の違反（SQLSTATE 23505）から、どの項目の重複かを取り出す（RV1-006）。
 * 事前の重複確認（assertNoDuplicate）をすり抜けた競合（ロックを取らない CLI など）でも、画面が項目ごとの
 * 文言を出せるよう、制約名（uq_users_login_id・uq_users_display_name）から項目名を決める。
 * Prisma・ドライバーのエラーの入れ子（meta・cause・driverAdapterError）の中から、制約名と列名を探す。
 * 値（重複した内容）は読まない・返さない。
 */
type UserField = 'loginId' | 'displayName';

const CONSTRAINT_TO_FIELD: readonly (readonly [needle: string, field: UserField])[] = [
  ['uq_users_login_id', 'loginId'],
  ['uq_users_display_name', 'displayName'],
];

const COLUMN_TO_FIELD: Readonly<Record<string, UserField>> = {
  login_id: 'loginId',
  display_name: 'displayName',
};

/** 制約名・列名・メッセージが入りうる項目。入れ子をたどる。 */
const NESTED_KEYS = [
  'constraint',
  'fields',
  'target',
  'message',
  'originalMessage',
  'meta',
  'cause',
  'originalError',
  'driverAdapterError',
] as const;

function collect(value: unknown, out: string[], depth: number): void {
  if (depth > 6) return;
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) collect(v, out, depth + 1);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const e = value as Record<string, unknown>;
  for (const k of NESTED_KEYS) if (k in e) collect(e[k], out, depth + 1);
}

/** 重複した項目（loginId・displayName）。取り出せなければ空（呼び出し側は項目なしの 409 にする）。 */
export function uniqueViolationFields(err: unknown): UserField[] {
  const strings: string[] = [];
  collect(err, strings, 0);
  const found = new Set<UserField>();
  for (const s of strings) {
    for (const [needle, field] of CONSTRAINT_TO_FIELD) if (s.includes(needle)) found.add(field);
    const col = COLUMN_TO_FIELD[s];
    if (col !== undefined) found.add(col);
  }
  return [...found];
}
