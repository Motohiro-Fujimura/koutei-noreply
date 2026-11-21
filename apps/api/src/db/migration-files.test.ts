/**
 * マイグレーションと Prisma スキーマの静的な検査（DB を使わない）。
 * DB に適用した後の実在確認は schema.db.test.ts（pnpm test:db）。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  INITIAL_CATEGORIES,
  INITIAL_STATUSES,
  ORIGIN_ASSIGNEE_MEMO_PREFIX,
  WRITE_LOCK_KEY,
} from '@app/shared';

const prismaDir = resolve(import.meta.dirname, '../../prisma');
const schema = readFileSync(resolve(prismaDir, 'schema.prisma'), 'utf8');
const migrationsDir = resolve(prismaDir, 'migrations');
const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const sql = (name: string) => readFileSync(resolve(migrationsDir, name, 'migration.sql'), 'utf8');

const TABLES = [
  'users',
  'sessions',
  'login_throttles',
  'categories',
  'projects',
  'project_members',
  'processes',
  'statuses',
  'settings',
  'notices',
  'tasks',
  'change_histories',
  'audit_logs',
  'csv_imports',
  'csv_import_rows',
];

describe('Prisma スキーマ', () => {
  it('テーブルは設計どおり 15 個で、すべて @@map で snake_case の表名に対応づけている', () => {
    const mapped = [...schema.matchAll(/@@map\("([a-z_]+)"\)/g)].map((m) => m[1] as string);
    const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)];
    expect(models).toHaveLength(15);
    expect(mapped.filter((n) => TABLES.includes(n)).sort()).toEqual([...TABLES].sort());
  });

  it('工数は Decimal（float・double を使わない。DES-036）', () => {
    expect(schema).not.toMatch(/\bFloat\b/);
    expect(schema).toMatch(/plannedHours\s+Decimal\?.*@db\.Decimal\(5, 2\)/);
    expect(schema).toMatch(/actualHours\s+Decimal\?.*@db\.Decimal\(5, 2\)/);
  });

  it('日時は timestamptz(3)（timestamp without time zone を使わない）', () => {
    const dateTimeLines = schema
      .split('\n')
      .filter((l) => /\bDateTime\b/.test(l) && !l.includes('@db.Date'));
    expect(dateTimeLines.length).toBeGreaterThan(0);
    for (const l of dateTimeLines) expect(l).toContain('@db.Timestamptz(3)');
  });

  it('版管理する表（楽観ロック）に version と change_no がある', () => {
    for (const model of [
      'User',
      'Category',
      'Project',
      'Process',
      'Status',
      'Setting',
      'Notice',
      'Task',
    ]) {
      const body = schema.match(new RegExp(`model ${model} \\{[\\s\\S]*?\\n\\}`))?.[0] ?? '';
      expect(body, model).toMatch(/\bversion\s+Int\s+@default\(1\)/);
      expect(body, model).toMatch(/\bchangeNo\s+BigInt/);
    }
    // project_members は変更番号のみ（版管理しない）
    const members = schema.match(/model ProjectMember \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(members).toMatch(/changeNo\s+BigInt/);
    expect(members).not.toMatch(/\bversion\b/);
  });

  it('外部キーは物理削除を防ぐ（onDelete: Restrict）。取り込み行だけ Cascade', () => {
    const cascades = [...schema.matchAll(/onDelete: Cascade/g)];
    expect(cascades).toHaveLength(1);
    expect(schema.match(/model CsvImportRow \{[\s\S]*?\n\}/)?.[0]).toContain('onDelete: Cascade');
    expect(schema).not.toMatch(/onDelete: (SetNull|NoAction|SetDefault)/);
  });
});

describe('マイグレーション（DES-048）', () => {
  it('0001〜0009 が設計の順序・名前で並んでいる', () => {
    expect(migrationNames).toEqual([
      '0001_tables',
      '0002_constraints',
      '0003_sync',
      '0004_security',
      '0005_seed',
      '0006_ops_reset_mfa',
      '0007_tasks_seq',
      '0008_ops_redact_replace',
      '0009_ops_enroll_scheme_trim',
    ]);
  });

  it('0001 が 15 表・4 つの列挙型・2 つのシーケンスを作る', () => {
    const s = sql('0001_tables');
    expect([...s.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]).sort()).toEqual(
      [...TABLES].sort(),
    );
    expect([...s.matchAll(/CREATE TYPE "(\w+)"/g)].map((m) => m[1]).sort()).toEqual([
      'history_entity',
      'history_op',
      'import_status',
      'user_role',
    ]);
    expect(s).toContain('CREATE SEQUENCE "change_seq"');
    expect(s).toContain('CREATE SEQUENCE "anonymize_seq"');
  });

  it('追記専用の 2 表は GENERATED ALWAYS AS IDENTITY、順序キーは COLLATE "C"', () => {
    const s = sql('0001_tables');
    expect(s.match(/GENERATED ALWAYS AS IDENTITY/g)).toHaveLength(2);
    expect(s).toContain('"sort_key" VARCHAR(64) COLLATE "C" NOT NULL');
  });

  it('0002 に部分一意索引（論理削除した名前の再利用）と複合外部キーがある', () => {
    const s = sql('0002_constraints');
    for (const name of [
      'uq_categories_name_active',
      'uq_processes_project_name',
      'uq_statuses_name_active',
    ]) {
      expect(s).toMatch(new RegExp(`CREATE UNIQUE INDEX "${name}"[^;]*WHERE "deleted_at" IS NULL`));
    }
    expect(s).toContain('fk_tasks_process_same_project');
    expect(s).toContain('MATCH SIMPLE');
  });

  it('0003 の変更番号トリガーが、版管理する 9 表すべてに付いている', () => {
    const s = sql('0003_sync');
    const tables = [...s.matchAll(/CREATE TRIGGER "trg_(\w+)_change_no"/g)].map((m) => m[1]).sort();
    expect(tables).toEqual([
      'categories',
      'notices',
      'processes',
      'project_members',
      'projects',
      'settings',
      'statuses',
      'tasks',
      'users',
    ]);
    // users は認証の内部の更新（totp_last_step など）で変更番号を進めない。
    expect(s).toMatch(
      /BEFORE INSERT OR UPDATE OF "login_id", "display_name", "role", "is_active", "anonymized_at"\s+ON "users"/,
    );
  });

  it('0004：DDL の権限・UPDATE/DELETE を app_user に与えず、SECURITY DEFINER は search_path を固定する', () => {
    const s = sql('0004_security');
    expect(s).toContain(
      'REVOKE UPDATE, DELETE, TRUNCATE ON "change_histories", "audit_logs" FROM app_user',
    );
    expect(s).toContain('GRANT SELECT, INSERT ON "change_histories", "audit_logs" TO app_user');
    // DELETE は物理削除する 5 表だけ
    expect(s).toContain(
      'GRANT DELETE ON "sessions", "login_throttles", "csv_imports", "csv_import_rows", "notices" TO app_user',
    );
    // SECURITY DEFINER の関数はすべて search_path を pg_catalog, pg_temp に固定（SEC-011）
    // 関数の宣言部（本体を始める $$ まで）だけを見る
    const definers = [...s.matchAll(/CREATE FUNCTION[\s\S]*?\$\$/g)]
      .map((m) => m[0])
      .filter((f) => f.includes('SECURITY DEFINER'));
    expect(definers).toHaveLength(3);
    for (const f of definers) expect(f).toContain('SET search_path = pg_catalog, pg_temp');
    // 削除関数は batch_size の上限を検査する
    expect(s.match(/batch_size > 50000/g)).toHaveLength(2);
    // 所有者の付け替えの間だけ CREATE を与え、取り消す
    expect(s.indexOf('GRANT CREATE ON SCHEMA public TO app_purge')).toBeLessThan(
      s.indexOf('REVOKE CREATE ON SCHEMA public FROM app_purge'),
    );
    // EXECUTE の付与は所有者の付け替えより前（付け替え後は app_owner の GRANT・REVOKE が効かない）
    expect(s.indexOf('GRANT EXECUTE ON FUNCTION purge_expired_audit_logs')).toBeLessThan(
      s.indexOf('ALTER FUNCTION purge_expired_audit_logs(integer) OWNER TO app_purge'),
    );
    // 監査ログの発生日時は DB の時刻に固定（SEC-012）
    expect(s).toContain('NEW.occurred_at := now()');
  });

  it('0004：ops_create_first_admin の advisory lock のキーは共有パッケージの WRITE_LOCK_KEY と同じ', () => {
    expect(sql('0004_security')).toContain(`pg_advisory_xact_lock(${WRITE_LOCK_KEY})`);
  });

  it('0005：初期データは共有パッケージの定数と一致する（状態5・区分3・期限間近日数3）', () => {
    const s = sql('0005_seed');
    const statuses = [...s.matchAll(/\('([^']+)', (\d), (true|false)\)/g)].map((m) => ({
      name: m[1],
      order: Number(m[2]),
      isDone: m[3] === 'true',
    }));
    expect(statuses).toEqual(
      INITIAL_STATUSES.map((st, i) => ({ name: st.name, order: i + 1, isDone: st.isDone })),
    );
    const categories = [...s.matchAll(/\('([^']+)', (\d)\)/g)].map((m) => m[1]);
    expect(categories).toEqual([...INITIAL_CATEGORIES]);
    expect(s).toContain(`('due_soon_days', '3'::jsonb)`);
    // ユーザーの初期データは入れない（最初の管理者は ops_create_first_admin）
    expect(s).not.toMatch(/INSERT INTO "users"/);
  });

  it('0007：tasks.seq は IDENTITY で、既存の行は (created_at, id) の順に振る。変更番号のトリガーを止めて行う', () => {
    const s = sql('0007_tasks_seq');
    expect(s).toContain('ADD GENERATED ALWAYS AS IDENTITY');
    expect(s).toContain('ORDER BY "created_at", "id"');
    expect(s).toContain('DISABLE TRIGGER "trg_tasks_change_no"');
    expect(s).toContain('ENABLE TRIGGER "trg_tasks_change_no"');
    expect(s).toContain('CREATE UNIQUE INDEX "uq_tasks_seq"');
  });

  it('0006：ops_reset_mfa は SECURITY DEFINER・search_path 固定・app_ops だけに EXECUTE。登録コードは受け取るだけで作らない', () => {
    const s = sql('0006_ops_reset_mfa');
    const start = s.indexOf('CREATE FUNCTION ops_reset_mfa');
    const decl = s.slice(start, s.indexOf('AS $$', start)); // 宣言部（本体を始める $$ まで）
    expect(decl).toContain('SECURITY DEFINER');
    expect(decl).toContain('SET search_path = pg_catalog, pg_temp');
    expect(s).toContain('REVOKE ALL ON FUNCTION ops_reset_mfa(uuid, text, bytea) FROM PUBLIC');
    expect(s).toContain('GRANT EXECUTE ON FUNCTION ops_reset_mfa(uuid, text, bytea) TO app_ops');
    expect(s).not.toMatch(/TO app_(user|bootstrap|purge|backup)/);
    // 書き込みの直列化のキーは共有パッケージの WRITE_LOCK_KEY と同じ
    expect(s).toContain(`pg_advisory_xact_lock(${WRITE_LOCK_KEY})`);
    // SEC-025：他に第二要素を登録済みの有効な管理者がいれば使えない／登録コードは対象が管理者のときだけ
    expect(s).toContain('totp_enrolled_at IS NOT NULL');
    expect(s).toContain("target.role <> 'admin'");
    // 通知の元（security.admin_event）と運用の記録（ops.reset_mfa）を残す。登録コードそのものは記録しない
    expect(s).toContain("'ops.reset_mfa'");
    expect(s).toContain("'security.admin_event'");
    expect(s).not.toMatch(/'reason',s*p_enroll_code_hash/);
  });

  it('0008：ops_redact_history_value・ops_replace_name_in_memos は SECURITY DEFINER・search_path 固定・app_ops だけに EXECUTE。元の値を監査ログに入れない', () => {
    const s = sql('0008_ops_redact_replace');
    for (const fn of ['ops_redact_history_value', 'ops_replace_name_in_memos']) {
      const start = s.indexOf(`CREATE FUNCTION ${fn}`);
      expect(start, fn).toBeGreaterThan(-1);
      const decl = s.slice(start, s.indexOf('AS $$', start));
      expect(decl, fn).toContain('SECURITY DEFINER');
      expect(decl, fn).toContain('SET search_path = pg_catalog, pg_temp');
    }
    expect(s).toContain(
      'GRANT EXECUTE ON FUNCTION ops_redact_history_value(bigint, text) TO app_ops',
    );
    expect(s).toContain(
      'GRANT EXECUTE ON FUNCTION ops_replace_name_in_memos(uuid, text[], text, boolean) TO app_ops',
    );
    expect(s).not.toMatch(/TO app_(user|bootstrap|purge|backup)/);
    expect(s).toContain(
      'REVOKE ALL ON FUNCTION ops_replace_origin_names(text, text[], text) FROM PUBLIC',
    );
    expect(s).toContain(`pg_advisory_xact_lock(${WRITE_LOCK_KEY})`);
    // 接頭辞は共有パッケージの定数と同じ文字列
    expect(s).toContain(ORIGIN_ASSIGNEE_MEMO_PREFIX.planned);
    expect(s).toContain(ORIGIN_ASSIGNEE_MEMO_PREFIX.actual);
    // 元の値・元の名前は監査ログに入れない
    expect(s).not.toMatch(/'(oldValue|newValue|oldNames|replacement)'/);
  });

  it('0009：登録コードの保存値の方式（32 バイト HMAC・印つき 33 バイト SHA-256）と空白の順序。権限を保つ', () => {
    const s = sql('0009_ops_enroll_scheme_trim');
    expect(s).toContain('get_byte(p_enroll_code_hash, 0) = 1');
    // 0008 の関数は CREATE OR REPLACE で直す（0008 は書き換えない）。順序は btrim(normalize(x, NFKC), …)
    expect(s).toContain('CREATE OR REPLACE FUNCTION ops_replace_origin_names(');
    expect(s).toContain('CREATE OR REPLACE FUNCTION ops_replace_name_in_memos(');
    expect(s).not.toMatch(/normalize\(btrim\(/);
    expect(s).toContain("btrim(normalize(x, NFKC), E' \\t\\r')");
    for (const fn of ['ops_reset_mfa', 'ops_create_first_admin', 'ops_replace_name_in_memos']) {
      const start = s.indexOf(`CREATE OR REPLACE FUNCTION ${fn}`);
      expect(start, fn).toBeGreaterThan(-1);
      const decl = s.slice(start, s.indexOf('AS $$', start));
      expect(decl, fn).toContain('SECURITY DEFINER');
      expect(decl, fn).toContain('SET search_path = pg_catalog, pg_temp');
    }
    expect(s).toContain('GRANT EXECUTE ON FUNCTION ops_reset_mfa(uuid, text, bytea) TO app_ops');
    expect(s).toContain(
      'GRANT EXECUTE ON FUNCTION ops_create_first_admin(text, text, text, bytea) TO app_bootstrap',
    );
    expect(s).not.toMatch(/TO app_(user|purge|backup)/);
  });

  it('秘密情報（パスワード・鍵）をマイグレーションに書いていない', () => {
    for (const name of migrationNames) {
      expect(sql(name), name).not.toMatch(/PASSWORD\s+'|password\s*=\s*'/i);
    }
  });
});
