/**
 * DB に適用したスキーマの実在確認（DES-048 のドリフト検査、DES-049 の権限の検査）。
 * Prisma のスキーマで表せない手書き部分（部分一意索引・CHECK・複合外部キー・トリガー・関数・権限）が
 * 実際に効いていることを確かめる。
 *
 * 実行：pnpm --filter @app/api test:db（試験用 DB koutei_test にマイグレーションを適用済みであること）。
 * 書き込みは、各試験の最後に必ずロールバックするトランザクションの中で行う。
 * 接続：owner＝MIGRATION_DATABASE_URL（app_owner）、app＝DATABASE_URL（app_user）。
 * 安全のため、データベース名に "test" を含まない場合は実行しない。
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WRITE_LIMITS } from '@app/shared';
import { AppError } from '../http/app-error.js';
import { createPrismaClient } from './client.js';
import { createWriteTransaction } from './write-transaction.js';

const ownerUrl = process.env['MIGRATION_DATABASE_URL'] ?? '';
const appUrl = process.env['DATABASE_URL'] ?? '';

function assertTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.includes('test')) {
    throw new Error(`試験用ではないデータベースには実行できません（${name}）`);
  }
}

let owner: pg.Client;
let app: pg.Client;

beforeAll(async () => {
  if (!ownerUrl || !appUrl) {
    throw new Error('scripts/with-test-db.mjs 経由で実行してください（pnpm test:db）');
  }
  assertTestDatabase(ownerUrl);
  assertTestDatabase(appUrl);
  owner = new pg.Client({ connectionString: ownerUrl });
  app = new pg.Client({ connectionString: appUrl });
  await owner.connect();
  await app.connect();
});

afterAll(async () => {
  await owner.end();
  await app.end();
});

/** ロールバックするトランザクションの中で実行する。 */
async function inTx<T>(client: pg.Client, fn: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    return await fn();
  } finally {
    await client.query('ROLLBACK');
  }
}

/** 失敗するはずの文を実行し、SQLSTATE を返す（セーブポイントで、トランザクションを続けられるようにする）。 */
async function failCode(client: pg.Client, sql: string, params: unknown[] = []): Promise<string> {
  await client.query('SAVEPOINT s');
  try {
    await client.query(sql, params);
  } catch (e) {
    await client.query('ROLLBACK TO SAVEPOINT s');
    return (e as { code: string }).code;
  }
  await client.query('RELEASE SAVEPOINT s');
  return 'no-error';
}

/** 最小限の利用者・区分・状態・プロジェクトを作って ID を返す（owner の権限）。 */
async function fixture(c: pg.Client) {
  const user = await c.query<{ id: string }>(
    `INSERT INTO users (login_id, display_name, role, password_hash)
     VALUES ($1, $2, 'member', 'x') RETURNING id`,
    [`t-${randomUUID().slice(0, 8)}`, `試験${randomUUID().slice(0, 8)}`],
  );
  const category = await c.query<{ id: string }>(`SELECT id FROM categories LIMIT 1`);
  const status = await c.query<{ id: string }>(
    `SELECT id FROM statuses ORDER BY sort_order LIMIT 1`,
  );
  const project = async () =>
    (
      await c.query<{ id: string }>(
        `INSERT INTO projects (name, category_id) VALUES ($1, $2) RETURNING id`,
        [`P-${randomUUID()}`, category.rows[0]?.id],
      )
    ).rows[0]?.id as string;
  return {
    userId: user.rows[0]?.id as string,
    statusId: status.rows[0]?.id as string,
    project,
  };
}

const insertTask = `INSERT INTO tasks (project_id, process_id, name, status_id, sort_key, created_by, updated_by, progress)
  VALUES ($1, $2, 't', $3, 'a0', $4, $4, $5)`;

describe('テーブルと索引', () => {
  it('15 テーブルがある', async () => {
    const r = await owner.query<{ n: string }>(
      `SELECT count(*) AS n FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'`,
    );
    expect(Number(r.rows[0]?.n)).toBe(15);
  });

  it('部分一意索引・部分索引が実在する（WHERE 句つき）', async () => {
    const r = await owner.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`,
    );
    const defs = new Map(r.rows.map((x) => [x.indexname, x.indexdef]));
    for (const name of [
      'uq_categories_name_active',
      'uq_processes_project_name',
      'uq_statuses_name_active',
      'idx_project_members_user',
      'idx_tasks_project_active',
      'idx_tasks_status_sort',
      'idx_tasks_planned_assignee',
      'idx_tasks_actual_assignee',
      'idx_tasks_planned_end',
      'idx_tasks_process',
    ]) {
      expect(defs.get(name), name).toMatch(/WHERE/);
    }
    // 変更番号の索引は、削除の検知のため部分索引にしない
    expect(defs.get('idx_tasks_change_no')).not.toMatch(/WHERE/);
    expect(defs.get('brin_ch_occurred_at')).toMatch(/USING brin/);
    expect(defs.get('brin_audit_occurred_at')).toMatch(/USING brin/);
    expect(defs.get('idx_ch_entity')).toMatch(/occurred_at DESC, id DESC/);
  });

  it('tasks.seq は GENERATED ALWAYS AS IDENTITY・NOT NULL・一意（0007。RV4-005）', async () => {
    const col = await owner.query<{
      is_identity: string;
      identity_generation: string;
      is_nullable: string;
    }>(
      `SELECT is_identity, identity_generation, is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'tasks' AND column_name = 'seq'`,
    );
    expect(col.rows[0]).toEqual({
      is_identity: 'YES',
      identity_generation: 'ALWAYS',
      is_nullable: 'NO',
    });
    const idx = await owner.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'tasks' AND indexname = 'uq_tasks_seq'`,
    );
    expect(idx.rows[0]?.indexdef).toMatch(/UNIQUE INDEX uq_tasks_seq .*(seq)/);
  });

  it('追記専用の 2 表の主キーは GENERATED ALWAYS AS IDENTITY', async () => {
    const r = await owner.query<{
      table_name: string;
      is_identity: string;
      identity_generation: string;
    }>(
      `SELECT table_name, is_identity, identity_generation FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'id' AND table_name IN ('change_histories', 'audit_logs')`,
    );
    expect(r.rows).toHaveLength(2);
    for (const row of r.rows) {
      expect(row.is_identity).toBe('YES');
      expect(row.identity_generation).toBe('ALWAYS');
    }
  });

  it('tasks.sort_key は COLLATE "C"', async () => {
    const r = await owner.query<{ collation_name: string }>(
      `SELECT collation_name FROM information_schema.columns
       WHERE table_name = 'tasks' AND column_name = 'sort_key'`,
    );
    expect(r.rows[0]?.collation_name).toBe('C');
  });

  it('DB の設定：UTC・read committed、app_user はトランザクション中の無通信 10 秒で切る', async () => {
    expect(
      (await app.query<{ v: string }>("SELECT current_setting('timezone') AS v")).rows[0]?.v,
    ).toBe('UTC');
    expect(
      (
        await app.query<{ v: string }>(
          "SELECT current_setting('default_transaction_isolation') AS v",
        )
      ).rows[0]?.v,
    ).toBe('read committed');
    expect(
      (
        await app.query<{ v: string }>(
          "SELECT current_setting('idle_in_transaction_session_timeout') AS v",
        )
      ).rows[0]?.v,
    ).toBe('10s');
  });
});

describe('初期データ（0005）', () => {
  // 0005 が入れた行だけを見る。表全体を見ると、ほかの試験が残した行（有効な区分など）で結果が変わる（BUG-003）。
  // 初期データの行には固定の ID がないため、マイグレーションの 1 文で同時に作られた最も古い行（作成日時が同じ）とする。
  // 名前・順序・完了扱いは、試験（settings.db の後始末）が初期の値へ戻す前提。
  it('状態 5 つ（完了だけ完了扱い）・区分 3 つ・期限間近日数 3', async () => {
    const st = await owner.query<{ name: string; sort_order: number; is_done: boolean }>(
      `SELECT name, sort_order, is_done FROM statuses
       WHERE deleted_at IS NULL AND created_at = (SELECT min(created_at) FROM statuses)
       ORDER BY sort_order`,
    );
    expect(st.rows.map((r) => [r.name, r.sort_order])).toEqual([
      ['未対応', 1],
      ['対応中', 2],
      ['対応済み', 3],
      ['確認済み', 4],
      ['完了', 5],
    ]);
    expect(st.rows.filter((r) => r.is_done).map((r) => r.name)).toEqual(['完了']);
    const cat = await owner.query<{ name: string; sort_order: number }>(
      `SELECT name, sort_order FROM categories
       WHERE deleted_at IS NULL AND created_at = (SELECT min(created_at) FROM categories)
       ORDER BY sort_order`,
    );
    expect(cat.rows.map((r) => [r.name, r.sort_order])).toEqual([
      ['新規開発', 1],
      ['保守運用', 2],
      ['改善提案', 3],
    ]);
    const s = await owner.query<{ value: number }>(
      `SELECT value FROM settings WHERE key = 'due_soon_days'`,
    );
    expect(s.rows[0]?.value).toBe(3);
  });
});

describe('変更番号（DES-044）', () => {
  it('INSERT・UPDATE のたびに change_no が増える。current_change_no() が最大値を返す', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const a = await owner.query<{ change_no: string }>(
        `SELECT change_no FROM users WHERE id = $1`,
        [f.userId],
      );
      await owner.query(`UPDATE users SET display_name = $2 WHERE id = $1`, [
        f.userId,
        `改${randomUUID()}`,
      ]);
      const b = await owner.query<{ change_no: string }>(
        `SELECT change_no FROM users WHERE id = $1`,
        [f.userId],
      );
      expect(BigInt(b.rows[0]?.change_no ?? 0)).toBeGreaterThan(BigInt(a.rows[0]?.change_no ?? 0));
      const cur = await owner.query<{ n: string }>(`SELECT current_change_no() AS n`);
      expect(BigInt(cur.rows[0]?.n ?? 0)).toBeGreaterThanOrEqual(BigInt(b.rows[0]?.change_no ?? 0));
    });
  });

  it('users：認証の内部の更新（totp_last_step）では変更番号を進めない', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const before = await owner.query<{ change_no: string }>(
        `SELECT change_no FROM users WHERE id = $1`,
        [f.userId],
      );
      await owner.query(
        `UPDATE users SET totp_last_step = 123, password_hash = 'y' WHERE id = $1`,
        [f.userId],
      );
      const after = await owner.query<{ change_no: string }>(
        `SELECT change_no FROM users WHERE id = $1`,
        [f.userId],
      );
      expect(after.rows[0]?.change_no).toBe(before.rows[0]?.change_no);
      await owner.query(`UPDATE users SET is_active = false WHERE id = $1`, [f.userId]);
      const changed = await owner.query<{ change_no: string }>(
        `SELECT change_no FROM users WHERE id = $1`,
        [f.userId],
      );
      expect(BigInt(changed.rows[0]?.change_no ?? 0)).toBeGreaterThan(
        BigInt(before.rows[0]?.change_no ?? 0),
      );
    });
  });

  it('アプリ（app_user）の INSERT でもトリガーが採番できる（シーケンスの USAGE）', async () => {
    await inTx(app, async () => {
      const r = await app.query<{ change_no: string }>(
        `INSERT INTO categories (name, sort_order) VALUES ($1, 99) RETURNING change_no`,
        [`区分${randomUUID()}`],
      );
      expect(BigInt(r.rows[0]?.change_no ?? 0)).toBeGreaterThan(0n);
    });
  });
});

describe('制約（詳細設計_データ 2.2）', () => {
  it('タスク：進捗率 0・100 は通り、-1・101 は拒否（23514）', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      await owner.query(insertTask, [p, null, f.statusId, f.userId, 0]);
      await owner.query(insertTask, [p, null, f.statusId, f.userId, 100]);
      expect(await failCode(owner, insertTask, [p, null, f.statusId, f.userId, 101])).toBe('23514');
      expect(await failCode(owner, insertTask, [p, null, f.statusId, f.userId, -1])).toBe('23514');
    });
  });

  it('タスク：工数は numeric(5,2)（999.99 は通り、1000 は桁あふれ 22003、負数は 23514）', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      const sql = `INSERT INTO tasks (project_id, name, status_id, sort_key, created_by, updated_by, planned_hours)
        VALUES ($1, 't', $2, 'a0', $3, $3, $4)`;
      await owner.query(sql, [p, f.statusId, f.userId, '999.99']);
      expect(await failCode(owner, sql, [p, f.statusId, f.userId, '1000'])).toBe('22003');
      expect(await failCode(owner, sql, [p, f.statusId, f.userId, '-0.01'])).toBe('23514');
    });
  });

  it('タスク：日付の範囲・開始≦終了、実績日時は分単位', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      const base = `INSERT INTO tasks (project_id, name, status_id, sort_key, created_by, updated_by, %COLS%)
        VALUES ($1, 't', $2, 'a0', $3, $3, %VALS%)`;
      const q = (cols: string, vals: string) =>
        base.replace('%COLS%', cols).replace('%VALS%', vals);
      const args = [p, f.statusId, f.userId];
      expect(await failCode(owner, q('planned_end_date', `'2100-01-01'`), args)).toBe('23514');
      expect(await failCode(owner, q('planned_start_date', `'1999-12-31'`), args)).toBe('23514');
      expect(
        await failCode(
          owner,
          q('planned_start_date, planned_end_date', `'2026-02-02', '2026-02-01'`),
          args,
        ),
      ).toBe('23514');
      expect(await failCode(owner, q('actual_start_at', `'2026-02-01 09:00:30+09'`), args)).toBe(
        '23514',
      );
      expect(
        await failCode(
          owner,
          q('actual_start_at, actual_end_at', `'2026-02-01 10:00+09', '2026-02-01 09:00+09'`),
          args,
        ),
      ).toBe('23514');
      await owner.query(q('actual_start_at', `'2026-02-01 09:00+09'`), args);
    });
  });

  it('タスク：順序キーの文字・削除の組（deleted_at と deleted_by）・メモの空文字', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      const sql = (extraCols: string, extraVals: string) =>
        `INSERT INTO tasks (project_id, name, status_id, sort_key, created_by, updated_by${extraCols})
         VALUES ($1, 't', $2, $4, $3, $3${extraVals})`;
      expect(await failCode(owner, sql('', ''), [p, f.statusId, f.userId, 'a-0'])).toBe('23514');
      expect(
        await failCode(owner, sql(', deleted_at', ', now()'), [p, f.statusId, f.userId, 'a0']),
      ).toBe('23514');
      expect(await failCode(owner, sql(', memo', ", ''"), [p, f.statusId, f.userId, 'a0'])).toBe(
        '23514',
      );
    });
  });

  it('タスク：他のプロジェクトの工程を指せない（複合外部キー 23503）。工程なしは可', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p1 = await f.project();
      const p2 = await f.project();
      const proc = await owner.query<{ id: string }>(
        `INSERT INTO processes (project_id, name, sort_order) VALUES ($1, '設計', 1) RETURNING id`,
        [p1],
      );
      const processId = proc.rows[0]?.id;
      await owner.query(insertTask, [p1, processId, f.statusId, f.userId, 0]);
      expect(await failCode(owner, insertTask, [p2, processId, f.statusId, f.userId, 0])).toBe(
        '23503',
      );
      await owner.query(insertTask, [p2, null, f.statusId, f.userId, 0]);
    });
  });

  it('論理削除した名前は再利用できるが、有効な間は重複できない（部分一意 23505）', async () => {
    await inTx(owner, async () => {
      await owner.query(`INSERT INTO statuses (name, sort_order) VALUES ('試験状態', 90)`);
      expect(
        await failCode(owner, `INSERT INTO statuses (name, sort_order) VALUES ('試験状態', 91)`),
      ).toBe('23505');
      await owner.query(`UPDATE statuses SET deleted_at = now() WHERE name = '試験状態'`);
      await owner.query(`INSERT INTO statuses (name, sort_order) VALUES ('試験状態', 92)`);
    });
  });

  it('プロジェクト名は全体で一意（アーカイブ済みを含む）', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      const name = (
        await owner.query<{ name: string }>(`SELECT name FROM projects WHERE id = $1`, [p])
      ).rows[0]?.name;
      const cat = (await owner.query<{ id: string }>(`SELECT id FROM categories LIMIT 1`)).rows[0]
        ?.id;
      expect(
        await failCode(owner, `INSERT INTO projects (name, category_id) VALUES ($1, $2)`, [
          name,
          cat,
        ]),
      ).toBe('23505');
    });
  });

  it('設定：期限間近日数は 0〜14 の整数だけ', async () => {
    await inTx(owner, async () => {
      const sql = `UPDATE settings SET value = $1::jsonb WHERE key = 'due_soon_days'`;
      await owner.query(sql, ['0']);
      await owner.query(sql, ['14']);
      for (const bad of ['15', '-1', '"3"', '2.5', 'null']) {
        expect(await failCode(owner, sql, [bad]), bad).toBe('23514');
      }
    });
  });

  it('利用者：ログイン ID の形式（大文字・短すぎ）・登録コードの組・初期パスワードの期限の整合', async () => {
    await inTx(owner, async () => {
      const ins = (loginId: string, extraCols = '', extraVals = '') =>
        `INSERT INTO users (login_id, display_name, role, password_hash${extraCols})
         VALUES ('${loginId}', 'n${randomUUID()}', 'member', 'x'${extraVals})`;
      expect(await failCode(owner, ins('Abc'))).toBe('23514');
      expect(await failCode(owner, ins('ab'))).toBe('23514');
      expect(
        await failCode(owner, ins('abc-1', ', mfa_enroll_code_hash', `, '\\x00'::bytea`)),
      ).toBe('23514');
      expect(
        await failCode(
          owner,
          ins('abc-2', ', must_change_password, initial_password_expires_at', ', false, now()'),
        ),
      ).toBe('23514');
      expect(await failCode(owner, ins('abc-3', ', totp_enrolled_at', ', now()'))).toBe('23514');
      await owner.query(ins('abc-ok'));
    });
  });

  it('プロジェクト：アーカイブの組（is_archived と archived_at）・期間の順序', async () => {
    await inTx(owner, async () => {
      const cat = (await owner.query<{ id: string }>(`SELECT id FROM categories LIMIT 1`)).rows[0]
        ?.id;
      const ins = (cols: string, vals: string) =>
        `INSERT INTO projects (name, category_id, ${cols}) VALUES ('P-${randomUUID()}', '${cat}', ${vals})`;
      expect(await failCode(owner, ins('is_archived', 'true'))).toBe('23514');
      expect(await failCode(owner, ins('start_date, end_date', `'2026-02-02', '2026-02-01'`))).toBe(
        '23514',
      );
    });
  });

  it('変更履歴：field_name は update のときだけ', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      const ins = (op: string, field: string | null) =>
        owner.query(
          `INSERT INTO change_histories (batch_id, entity_type, entity_id, project_id, operation, field_name, actor_id)
           VALUES ($1, 'task', $1, $2, $3::history_op, $4, $5)`,
          [randomUUID(), p, op, field, f.userId],
        );
      await ins('update', 'name');
      await ins('create', null);
      await expect(ins('update', null)).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('外部キーは物理削除を防ぐ（親の削除は 23503）。取り込み行だけ親に連動して消える', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      expect(await failCode(owner, `DELETE FROM users WHERE id = $1`, [f.userId])).toBe('no-error'); // 参照がなければ消せる
      const f2 = await fixture(owner);
      const p = await f2.project();
      await owner.query(insertTask, [p, null, f2.statusId, f2.userId, 0]);
      expect(await failCode(owner, `DELETE FROM projects WHERE id = $1`, [p])).toBe('23503');

      const imp = await owner.query<{ id: string }>(
        `INSERT INTO csv_imports (created_by, file_name, file_sha256, encoding, total_rows, summary)
         VALUES ($1, 'a.csv', repeat('a', 64), 'UTF-8', 1, '{}') RETURNING id`,
        [f2.userId],
      );
      const id = imp.rows[0]?.id;
      await owner.query(
        `INSERT INTO csv_import_rows (import_id, row_no, data) VALUES ($1, 1, '{}')`,
        [id],
      );
      await owner.query(`DELETE FROM csv_imports WHERE id = $1`, [id]);
      const left = await owner.query(`SELECT 1 FROM csv_import_rows WHERE import_id = $1`, [id]);
      expect(left.rowCount).toBe(0);
    });
  });
});

describe('権限（DES-049）', () => {
  it('app_user：監査ログ・変更履歴は追加と参照のみ（UPDATE・DELETE・TRUNCATE は 42501）', async () => {
    await inTx(app, async () => {
      await app.query(`INSERT INTO audit_logs (action, result) VALUES ('試験', 'success')`);
      await app.query(`SELECT count(*) FROM audit_logs`);
      for (const sql of [
        `UPDATE audit_logs SET action = 'x'`,
        `DELETE FROM audit_logs`,
        `TRUNCATE audit_logs`,
        `UPDATE change_histories SET field_name = 'x'`,
        `DELETE FROM change_histories`,
        `TRUNCATE change_histories`,
      ]) {
        expect(await failCode(app, sql), sql).toBe('42501');
      }
    });
  });

  it('app_user：監査ログの発生日時は DB の時刻に固定される（過去の日時を入れられない。SEC-012）', async () => {
    await inTx(app, async () => {
      const r = await app.query<{ occurred_at: Date }>(
        `INSERT INTO audit_logs (action, result, occurred_at) VALUES ('試験', 'success', '2001-01-01') RETURNING occurred_at`,
      );
      const age = Date.now() - (r.rows[0]?.occurred_at.getTime() ?? 0);
      expect(Math.abs(age)).toBeLessThan(60_000);
    });
  });

  it('app_user：DDL 不可。論理削除の表・利用者の物理削除は不可。物理削除する表は可', async () => {
    await inTx(app, async () => {
      expect(await failCode(app, `CREATE TABLE evil (id int)`)).toBe('42501');
      expect(await failCode(app, `ALTER TABLE tasks ADD COLUMN x int`)).toBe('42501');
      expect(await failCode(app, `DROP TABLE audit_logs`)).toBe('42501');
      expect(await failCode(app, `DELETE FROM tasks`)).toBe('42501');
      expect(await failCode(app, `DELETE FROM users`)).toBe('42501');
      expect(await failCode(app, `DELETE FROM statuses`)).toBe('42501');
      expect(await failCode(app, `DELETE FROM sessions`)).toBe('no-error');
      expect(await failCode(app, `DELETE FROM login_throttles`)).toBe('no-error');
      expect(await failCode(app, `DELETE FROM notices`)).toBe('no-error');
      expect(await failCode(app, `DELETE FROM csv_imports`)).toBe('no-error');
    });
  });

  it('app_user：スキーマに一時表以外を作れない／関数の定義変更もできない', async () => {
    await inTx(app, async () => {
      expect(
        await failCode(app, `CREATE FUNCTION f() RETURNS int LANGUAGE sql AS 'SELECT 1'`),
      ).toBe('42501');
      expect(await failCode(app, `ALTER ROLE app_user SUPERUSER`)).toBe('42501');
    });
  });

  it('SECURITY DEFINER の関数：所有者・search_path・EXECUTE の付与先（SEC-011）', async () => {
    const r = await owner.query<{
      proname: string;
      owner: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      grantees: string[];
    }>(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig,
              COALESCE((SELECT array_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END)
                        FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                        WHERE a.privilege_type = 'EXECUTE'), '{}') AS grantees
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef`,
    );
    const byName = new Map(r.rows.map((x) => [x.proname, x]));
    expect([...byName.keys()].sort()).toEqual([
      'ops_create_first_admin',
      'ops_redact_history_value',
      'ops_replace_name_in_memos',
      'ops_reset_mfa',
      'purge_expired_audit_logs',
      'purge_expired_change_histories',
    ]);
    for (const row of r.rows) {
      expect(row.proconfig, row.proname).toContain('search_path=pg_catalog, pg_temp');
      expect(row.grantees, row.proname).not.toContain('PUBLIC');
    }
    for (const fn of ['purge_expired_audit_logs', 'purge_expired_change_histories']) {
      expect(byName.get(fn)?.owner).toBe('app_purge');
      expect(byName.get(fn)?.grantees.sort()).toEqual(['app_purge', 'app_user']);
    }
    expect(byName.get('ops_create_first_admin')?.owner).toBe('app_owner');
    expect(byName.get('ops_create_first_admin')?.grantees.sort()).toEqual(
      ['app_bootstrap', 'app_owner'].sort(), // app_ops には付けない（SEC-042）
    );
    expect(byName.get('ops_reset_mfa')?.owner).toBe('app_owner');
    expect(byName.get('ops_reset_mfa')?.grantees.sort()).toEqual(['app_ops', 'app_owner']); // 0006
    for (const fn of ['ops_redact_history_value', 'ops_replace_name_in_memos']) {
      expect(byName.get(fn)?.owner, fn).toBe('app_owner');
      expect(byName.get(fn)?.grantees.sort(), fn).toEqual(['app_ops', 'app_owner']); // 0008
    }
  });

  it('app_purge は CREATE 権限を持たず、app_user は app_purge のメンバーではない', async () => {
    const create = await owner.query<{ ok: boolean }>(
      `SELECT has_schema_privilege('app_purge', 'public', 'CREATE') AS ok`,
    );
    expect(create.rows[0]?.ok).toBe(false);
    const member = await owner.query<{ ok: boolean }>(
      `SELECT pg_has_role('app_user', 'app_purge', 'MEMBER') AS ok`,
    );
    expect(member.rows[0]?.ok).toBe(false);
    const login = await owner.query<{ rolcanlogin: boolean }>(
      `SELECT rolcanlogin FROM pg_roles WHERE rolname = 'app_purge'`,
    );
    expect(login.rows[0]?.rolcanlogin).toBe(false);
  });

  it('保持期間の削除関数：1年超の監査ログだけを消し、batch_size の範囲外は拒否する', async () => {
    await inTx(owner, async () => {
      await owner.query(`ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_occurred_at`);
      await owner.query(
        `INSERT INTO audit_logs (action, result, occurred_at, reason_code) VALUES
         ('試験', 'success', now() - interval '13 months', 'old'),
         ('試験', 'success', now() - interval '11 months', 'recent')`,
      );
      await owner.query(`ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_occurred_at`);
      await owner.query(`SET LOCAL ROLE app_purge`);
      const del = await owner.query<{ n: number }>(`SELECT purge_expired_audit_logs(50000) AS n`);
      expect(del.rows[0]?.n).toBeGreaterThanOrEqual(1);
      expect(await failCode(owner, `SELECT purge_expired_audit_logs(0)`)).toBe('P0001');
      expect(await failCode(owner, `SELECT purge_expired_audit_logs(50001)`)).toBe('P0001');
      await owner.query(`RESET ROLE`);
      const left = await owner.query<{ reason_code: string }>(
        `SELECT reason_code FROM audit_logs WHERE reason_code IN ('old', 'recent')`,
      );
      expect(left.rows.map((r) => r.reason_code)).toEqual(['recent']);
    });
  });

  it('app_user は削除関数を呼べるが、一時表を作れない（TEMP 権限なし。SEC-011 の差し替えの前提を断つ）', async () => {
    await inTx(app, async () => {
      await app.query('SELECT purge_expired_audit_logs(10)');
      expect(await failCode(app, 'CREATE TEMP TABLE audit_logs (id bigint)')).toBe('42501');
    });
  });
});

describe('最初の管理者の作成 ops_create_first_admin（ADR-003、設計 2.5）', () => {
  const hash =
    '$argon2id$v=19$m=65536,t=3,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g';
  const code = Buffer.alloc(32, 7);

  async function noActiveAdmin() {
    await owner.query(`UPDATE users SET is_active = false WHERE role = 'admin'`);
  }

  it('有効な管理者がいなければ作れる：72 時間・登録コード 24 時間・監査ログ 2 件', async () => {
    await inTx(owner, async () => {
      await noActiveAdmin();
      await owner.query(`SET LOCAL ROLE app_bootstrap`);
      const loginId = `boot-${randomUUID().slice(0, 8)}`;
      const r = await owner.query<{ id: string }>(
        `SELECT ops_create_first_admin($1, $2, $3, $4) AS id`,
        [loginId.toUpperCase(), `ＢＯＯＴ${randomUUID().slice(0, 6)}`, hash, code],
      );
      await owner.query(`RESET ROLE`);
      const id = r.rows[0]?.id;
      const u = await owner.query<{
        login_id: string;
        role: string;
        must_change_password: boolean;
        pw_h: number;
        enroll_h: number;
        display_name: string;
      }>(
        `SELECT login_id, role, must_change_password, display_name,
                extract(epoch FROM (initial_password_expires_at - now()))/3600 AS pw_h,
                extract(epoch FROM (mfa_enroll_code_expires_at - now()))/3600 AS enroll_h
         FROM users WHERE id = $1`,
        [id],
      );
      const row = u.rows[0];
      expect(row?.login_id).toBe(loginId); // 小文字に正規化
      expect(row?.display_name).toMatch(/^BOOT/); // NFKC に正規化
      expect(row?.role).toBe('admin');
      expect(row?.must_change_password).toBe(true);
      expect(Number(row?.pw_h)).toBeGreaterThan(71.9);
      expect(Number(row?.pw_h)).toBeLessThan(72.001); // timestamptz(3) の丸め
      expect(Number(row?.enroll_h)).toBeGreaterThan(23.9);
      const audits = await owner.query<{
        action: string;
        actor_user_id: string | null;
        detail: unknown;
      }>(`SELECT action, actor_user_id, detail FROM audit_logs WHERE target_id = $1 ORDER BY id`, [
        id,
      ]);
      expect(audits.rows.map((a) => a.action)).toEqual([
        'user.bootstrap',
        'ops.create_first_admin',
      ]);
      // 秘密の値（ハッシュ・登録コード）を監査ログに残さない
      expect(JSON.stringify(audits.rows)).not.toContain('argon2');
    });
  });

  it('有効な管理者がすでにいれば拒否（42501）。2 回目も同じ', async () => {
    await inTx(owner, async () => {
      await noActiveAdmin();
      await owner.query(`SET LOCAL ROLE app_bootstrap`);
      const ok = `SELECT ops_create_first_admin($1, $2, $3, $4)`;
      await owner.query(ok, [
        `boot-${randomUUID().slice(0, 8)}`,
        `a${randomUUID().slice(0, 6)}`,
        hash,
        code,
      ]);
      expect(
        await failCode(owner, ok, [
          `boot-${randomUUID().slice(0, 8)}`,
          `b${randomUUID().slice(0, 6)}`,
          hash,
          code,
        ]),
      ).toBe('42501');
    });
  });

  it('Argon2id でないハッシュ・32 バイトでない登録コードは拒否', async () => {
    await inTx(owner, async () => {
      await noActiveAdmin();
      await owner.query(`SET LOCAL ROLE app_bootstrap`);
      const sql = `SELECT ops_create_first_admin($1, $2, $3, $4)`;
      expect(await failCode(owner, sql, ['boot-bad1', 'x1', 'plain-password', code])).toBe('P0001');
      expect(await failCode(owner, sql, ['boot-bad2', 'x2', hash, Buffer.alloc(8)])).toBe('P0001');
      expect(await failCode(owner, sql, ['boot-bad3', 'x3', hash, null])).toBe('P0001');
    });
  });

  it('実行できるのは app_bootstrap だけ。app_user・app_ops は不可（42501。SEC-042）', async () => {
    await inTx(app, async () => {
      const code42501 = await failCode(
        app,
        `SELECT ops_create_first_admin('boot-x1', 'x', $1, $2)`,
        [hash, code],
      );
      expect(code42501).toBe('42501');
    });
    await inTx(owner, async () => {
      await owner.query('SET LOCAL ROLE app_ops');
      expect(
        await failCode(owner, 'SELECT ops_create_first_admin($1, $2, $3, $4)', [
          'boot-x2',
          'x',
          hash,
          code,
        ]),
      ).toBe('42501');
    });
  });

  it('app_ops は確認の SELECT だけ：秘密の列は読めず、書き込めない', async () => {
    await inTx(owner, async () => {
      await owner.query(`SET LOCAL ROLE app_ops`);
      await owner.query(`SELECT id, login_id, role FROM users LIMIT 1`);
      await owner.query(`SELECT * FROM tasks LIMIT 1`);
      expect(await failCode(owner, `SELECT password_hash FROM users`)).toBe('42501');
      expect(await failCode(owner, `SELECT totp_secret_enc FROM users`)).toBe('42501');
      expect(await failCode(owner, `SELECT * FROM sessions`)).toBe('42501');
      expect(await failCode(owner, `UPDATE tasks SET name = 'x'`)).toBe('42501');
      expect(await failCode(owner, `DELETE FROM audit_logs`)).toBe('42501');
    });
  });
});

describe('第二要素の初期化 ops_reset_mfa（0006。SEC-025・SEC-009）', () => {
  const codeHash = Buffer.alloc(32, 9);

  /** 管理者を作る（owner の権限。ロールバックされるトランザクション内で使う）。 */
  async function admin(opts: {
    enrolled: boolean;
    active?: boolean;
    role?: string;
  }): Promise<string> {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO users (id, login_id, display_name, role, is_active, password_hash,
                          totp_secret_enc, totp_enrolled_at, totp_last_step)
       VALUES ($1, $2, $3, $4::user_role, $5, 'x', $6, $7, $8)`,
      [
        id,
        `rm-${id.slice(0, 8)}`,
        `rm${id.slice(0, 8)}`,
        opts.role ?? 'admin',
        opts.active ?? true,
        opts.enrolled ? Buffer.alloc(50, 1) : null,
        opts.enrolled ? new Date() : null,
        opts.enrolled ? 12345 : null,
      ],
    );
    return id;
  }

  /** ほかの有効な管理者がいない状態にする（全管理者が第二要素を失った想定）。 */
  const noOtherAdmins = () =>
    owner.query(`UPDATE users SET is_active = false WHERE role = 'admin'`);

  async function asOps<T>(fn: () => Promise<T>): Promise<T> {
    await owner.query('SET LOCAL ROLE app_ops');
    try {
      return await fn();
    } finally {
      await owner.query('RESET ROLE');
    }
  }

  it('第二要素を消して登録コードの HMAC を保存し、セッションを削除し、監査ログ 3 件（実行者・理由）を残す', async () => {
    await inTx(owner, async () => {
      await noOtherAdmins();
      const id = await admin({ enrolled: true });
      await owner.query(
        `INSERT INTO sessions (id_hash, user_id, csrf_token, absolute_expires_at)
         VALUES ($1, $2, 'c', now() + interval '1 hour')`,
        [Buffer.alloc(32, 3), id],
      );
      await asOps(() =>
        owner.query(`SELECT ops_reset_mfa($1, $2, $3)`, [id, '全管理者が端末を紛失', codeHash]),
      );
      const u = await owner.query<{
        totp_secret_enc: unknown;
        totp_enrolled_at: unknown;
        totp_last_step: unknown;
        mfa_enroll_code_hash: Buffer;
        hours: number;
        issued_by: string | null;
        version: number;
      }>(
        `SELECT totp_secret_enc, totp_enrolled_at, totp_last_step, mfa_enroll_code_hash, version,
                mfa_enroll_code_issued_by AS issued_by,
                extract(epoch FROM (mfa_enroll_code_expires_at - now()))/3600 AS hours
         FROM users WHERE id = $1`,
        [id],
      );
      const row = u.rows[0];
      expect(row?.totp_secret_enc).toBeNull();
      expect(row?.totp_enrolled_at).toBeNull();
      expect(row?.totp_last_step).toBeNull();
      expect(row?.mfa_enroll_code_hash.equals(codeHash)).toBe(true);
      expect(Number(row?.hours)).toBeGreaterThan(23.9);
      expect(row?.issued_by).toBeNull();
      expect(row?.version).toBe(2);
      const sessions = await owner.query(`SELECT 1 FROM sessions WHERE user_id = $1`, [id]);
      expect(sessions.rowCount).toBe(0);
      const audits = await owner.query<{ action: string; detail: Record<string, unknown> | null }>(
        `SELECT action, detail FROM audit_logs WHERE target_id = $1 ORDER BY id`,
        [id],
      );
      expect(audits.rows.map((a) => a.action)).toEqual([
        'ops.reset_mfa',
        'auth.mfa.enroll_code.issue',
        'security.admin_event',
      ]);
      expect(audits.rows[0]?.detail).toMatchObject({ reason: '全管理者が端末を紛失' });
      expect(audits.rows[0]?.detail?.['executedBy']).toBe('app_owner'); // session_user（試験では接続したロール）
      expect(audits.rows[2]?.detail).toMatchObject({ event: 'mfa_reset' });
      // 登録コードの HMAC を監査ログに残さない
      expect(JSON.stringify(audits.rows)).not.toContain(codeHash.toString('hex'));
    });
  });

  it('第二要素を登録済みの有効な管理者がほかにいれば拒否（42501）。無効・未登録の管理者は数えない', async () => {
    const call = `SELECT ops_reset_mfa($1, 'x', $2)`;
    await inTx(owner, async () => {
      await noOtherAdmins();
      const target = await admin({ enrolled: true });
      const other = await admin({ enrolled: true });
      expect(await asOps(() => failCode(owner, call, [target, codeHash]))).toBe('42501');
      await owner.query(`UPDATE users SET totp_enrolled_at = NULL WHERE id = $1`, [other]); // 未登録
      expect(await asOps(() => failCode(owner, call, [target, codeHash]))).toBe('no-error');
    });
    await inTx(owner, async () => {
      await noOtherAdmins();
      const target = await admin({ enrolled: true });
      await admin({ enrolled: true, active: false }); // 無効
      expect(await asOps(() => failCode(owner, call, [target, codeHash]))).toBe('no-error');
    });
  });

  it('対象が有効な管理者でなければ拒否（22023）、存在しなければ P0002。理由なし・登録コードの長さ違いは 22023', async () => {
    await inTx(owner, async () => {
      await noOtherAdmins();
      const member = await admin({ enrolled: false, role: 'member' });
      const inactive = await admin({ enrolled: true, active: false });
      const target = await admin({ enrolled: true });
      const call = (p: unknown[]) =>
        asOps(() => failCode(owner, `SELECT ops_reset_mfa($1, $2, $3)`, p));
      expect(await call([member, 'x', codeHash])).toBe('22023');
      expect(await call([inactive, 'x', codeHash])).toBe('22023');
      expect(await call([randomUUID(), 'x', codeHash])).toBe('P0002');
      expect(await call([target, '', codeHash])).toBe('22023');
      expect(await call([target, '   ', codeHash])).toBe('22023');
      expect(await call([target, 'x'.repeat(501), codeHash])).toBe('22023');
      expect(await call([target, 'x', Buffer.alloc(8)])).toBe('22023');
      expect(await call([target, 'x', null])).toBe('22023');
      expect(await call([target, 'x'.repeat(500), codeHash])).toBe('no-error'); // 500 文字は通る（境界）
    });
  });

  it('登録コードの保存値は、HMAC の 32 バイトか、印 0x01 つきの SHA-256 の 33 バイトだけ（0009。SEC-107）', async () => {
    await inTx(owner, async () => {
      await noOtherAdmins();
      const target = await admin({ enrolled: true });
      const call = (hash: Buffer) =>
        asOps(() => failCode(owner, `SELECT ops_reset_mfa($1, 'x', $2)`, [target, hash]));
      const sha = Buffer.concat([Buffer.from([1]), Buffer.alloc(32, 9)]);
      expect(await call(Buffer.concat([Buffer.from([2]), Buffer.alloc(32, 9)]))).toBe('22023'); // 知らない印
      expect(await call(Buffer.concat([sha, Buffer.from([0])]))).toBe('22023'); // 34 バイト
      expect(await call(Buffer.alloc(31))).toBe('22023');
      expect(await call(sha)).toBe('no-error');
      const row = await owner.query<{ h: Buffer }>(
        `SELECT mfa_enroll_code_hash AS h FROM users WHERE id = $1`,
        [target],
      );
      expect(row.rows[0]?.h.equals(sha)).toBe(true);
    });
  });

  it('ops_create_first_admin も同じ形の保存値を受け付ける（0009）', async () => {
    await inTx(owner, async () => {
      await noOtherAdmins();
      const pw = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA';
      const call = async (hash: Buffer) => {
        await owner.query('SET LOCAL ROLE app_bootstrap');
        try {
          return await failCode(
            owner,
            `SELECT ops_create_first_admin($1, '最初の管理者', $2, $3)`,
            [`b9-${randomUUID().slice(0, 8)}`, pw, hash],
          );
        } finally {
          await owner.query('RESET ROLE');
        }
      };
      expect(await call(Buffer.concat([Buffer.from([2]), Buffer.alloc(32)]))).toBe('P0001');
      expect(await call(Buffer.alloc(33))).toBe('P0001');
      expect(await call(Buffer.concat([Buffer.from([1]), Buffer.alloc(32, 5)]))).toBe('no-error');
    });
  });

  it('実行できるのは app_ops だけ（app_user・app_bootstrap は 42501）', async () => {
    const call = `SELECT ops_reset_mfa($1, 'x', $2)`;
    await inTx(owner, async () => {
      await noOtherAdmins();
      const target = await admin({ enrolled: true });
      await owner.query('SET LOCAL ROLE app_bootstrap');
      expect(await failCode(owner, call, [target, codeHash])).toBe('42501');
      await owner.query('RESET ROLE');
    });
    // app_user は別の接続（app_user のログイン）で確かめる。関数の存在・対象の有無によらず権限の検査が先
    await inTx(app, async () => {
      expect(await failCode(app, call, [randomUUID(), codeHash])).toBe('42501');
    });
  });
});

describe('運用の関数 ops_redact_history_value・ops_replace_name_in_memos（0008。SEC-093 ②・B-101）', () => {
  const REDACTED = '（管理者が伏せ字にしました）';
  const PLANNED = '移行元の予定担当者：';
  const ACTUAL = '移行元の実担当者：';
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  async function asOps<T>(fn: () => Promise<T>): Promise<T> {
    await owner.query('SET LOCAL ROLE app_ops');
    try {
      return await fn();
    } finally {
      await owner.query('RESET ROLE');
    }
  }

  async function history(
    f: Fixture,
    projectId: string,
    v: { field: string | null; oldValue: string | null; newValue: string | null },
  ): Promise<number> {
    const r = await owner.query<{ id: string }>(
      `INSERT INTO change_histories (batch_id, entity_type, entity_id, project_id, operation, field_name, old_value, new_value, actor_id)
       VALUES ($1, 'task', $2, $3, $4::history_op, $5, $6, $7, $8) RETURNING id`,
      [
        randomUUID(),
        randomUUID(),
        projectId,
        v.field === null ? 'create' : 'update',
        v.field,
        v.oldValue,
        v.newValue,
        f.userId,
      ],
    );
    return Number(r.rows[0]?.id);
  }

  async function task(f: Fixture, projectId: string, memo: string | null): Promise<string> {
    const r = await owner.query<{ id: string }>(
      `INSERT INTO tasks (project_id, name, status_id, sort_key, created_by, updated_by, memo)
       VALUES ($1, 't', $2, 'a0', $3, $3, $4) RETURNING id`,
      [projectId, f.statusId, f.userId, memo],
    );
    return r.rows[0]?.id as string;
  }

  async function anonymizedUser(): Promise<{ id: string; displayName: string }> {
    const id = randomUUID();
    // UUID 全体で一意にする。先頭 4 文字だけだと、製品の匿名化が試験用 DB に残した行（匿名化済み-0001 のような
    // 連番）と、16 進がたまたま数字 4 桁になったときに重なり、一意制約に当たる（BUG-003）。
    const displayName = `匿名化済み-${id}`;
    await owner.query(
      `INSERT INTO users (id, login_id, display_name, role, is_active, password_hash, anonymized_at)
       VALUES ($1, $2, $3, 'member', false, '!anonymized', now())`,
      [id, `an-${id}`, displayName],
    );
    return { id, displayName };
  }

  describe('ops_redact_history_value', () => {
    it('行の old_value・new_value（NULL でない側）を伏せ字にし、監査ログに元の値を残さない', async () => {
      await inTx(owner, async () => {
        const f = await fixture(owner);
        const p = await f.project();
        const secret = 'パスワードは Xy7-secret です';
        const both = await history(f, p, {
          field: 'memo',
          oldValue: secret,
          newValue: `${secret}!`,
        });
        const onlyNew = await history(f, p, { field: null, oldValue: null, newValue: secret });
        const other = await history(f, p, {
          field: 'memo',
          oldValue: '関係ない',
          newValue: '別の値',
        });
        await asOps(() =>
          owner.query(`SELECT ops_redact_history_value($1, $2)`, [both, '利用者の依頼']),
        );
        await asOps(() =>
          owner.query(`SELECT ops_redact_history_value($1, $2)`, [onlyNew, '依頼']),
        );
        const rows = await owner.query<{
          id: string;
          old_value: string | null;
          new_value: string | null;
        }>(`SELECT id, old_value, new_value FROM change_histories WHERE id = ANY($1::bigint[])`, [
          [both, onlyNew, other],
        ]);
        const byId = new Map(rows.rows.map((r) => [Number(r.id), r]));
        expect(byId.get(both)).toMatchObject({ old_value: REDACTED, new_value: REDACTED });
        expect(byId.get(onlyNew)).toMatchObject({ old_value: null, new_value: REDACTED });
        expect(byId.get(other)).toMatchObject({ old_value: '関係ない', new_value: '別の値' });
        const audits = await owner.query<{ detail: Record<string, unknown> }>(
          `SELECT detail FROM audit_logs
           WHERE action = 'ops.redact_history' AND (detail->>'historyId')::bigint = ANY($1::bigint[])
           ORDER BY id`,
          [[both, onlyNew]],
        );
        expect(audits.rows).toHaveLength(2);
        expect(audits.rows[0]?.detail).toMatchObject({
          executedBy: 'app_owner',
          reason: '利用者の依頼',
          historyId: both,
          fieldName: 'memo',
        });
        expect(JSON.stringify(audits.rows)).not.toContain('Xy7-secret');
      });
    });

    it('理由なし・長すぎる理由は 22023、存在しない行 ID は P0002。理由 500 文字は通る（境界）', async () => {
      await inTx(owner, async () => {
        const f = await fixture(owner);
        const p = await f.project();
        const id = await history(f, p, { field: 'memo', oldValue: 'a', newValue: 'b' });
        const call = (pid: number, reason: string | null) =>
          asOps(() => failCode(owner, `SELECT ops_redact_history_value($1, $2)`, [pid, reason]));
        expect(await call(id, '')).toBe('22023');
        expect(await call(id, '   ')).toBe('22023');
        expect(await call(id, null)).toBe('22023');
        expect(await call(id, 'x'.repeat(501))).toBe('22023');
        expect(await call(999_999_999, 'x')).toBe('P0002');
        expect(await call(id, 'x'.repeat(500))).toBe('no-error');
      });
    });

    it('実行できるのは app_ops だけ（app_user・app_bootstrap・app_purge・app_backup は 42501）', async () => {
      const call = `SELECT ops_redact_history_value(1, 'x')`;
      await inTx(owner, async () => {
        for (const role of ['app_bootstrap', 'app_purge', 'app_backup']) {
          await owner.query(`SET LOCAL ROLE ${role}`);
          expect(await failCode(owner, call), role).toBe('42501');
          await owner.query('RESET ROLE');
        }
      });
      await inTx(app, async () => {
        expect(await failCode(app, call)).toBe('42501');
      });
    });

    it('app_ops に change_histories の更新の権限は与えていない（関数だけが更新できる）', async () => {
      await inTx(owner, async () => {
        await owner.query('SET LOCAL ROLE app_ops');
        expect(await failCode(owner, `UPDATE change_histories SET old_value = 'x'`)).toBe('42501');
        await owner.query('RESET ROLE');
      });
    });
  });

  describe('ops_replace_name_in_memos', () => {
    const run = (p: unknown[]) =>
      asOps(() =>
        owner.query<{ n: number }>(`SELECT ops_replace_name_in_memos($1, $2, $3, $4) AS n`, p),
      );

    it('確認の実行（既定）は件数だけを返し、何も変えず、監査ログも書かない', async () => {
      await inTx(owner, async () => {
        const f = await fixture(owner);
        const p = await f.project();
        const u = await anonymizedUser();
        const memo = `本文\n${PLANNED}山田 太郎`;
        const t = await task(f, p, memo);
        await history(f, p, { field: 'memo', oldValue: null, newValue: memo });
        const before = await owner.query(
          `SELECT count(*) AS n FROM audit_logs WHERE action = 'ops.replace_name'`,
        );
        const r = await asOps(() =>
          owner.query<{ n: number }>(
            `SELECT ops_replace_name_in_memos($1, ARRAY['山田 太郎'], '匿名化の後始末') AS n`,
            [u.id],
          ),
        );
        expect(r.rows[0]?.n).toBe(2); // タスク 1 行＋履歴 1 行
        const same = await owner.query<{ memo: string; version: number }>(
          `SELECT memo, version FROM tasks WHERE id = $1`,
          [t],
        );
        expect(same.rows[0]).toMatchObject({ memo, version: 1 });
        const after = await owner.query(
          `SELECT count(*) AS n FROM audit_logs WHERE action = 'ops.replace_name'`,
        );
        expect(after.rows[0]).toEqual(before.rows[0]);
      });
    });

    it('実行：接頭辞の行の名前だけを置き換える（ほかの行・本文の同じ名前は変えない）。全角半角の違う名前も一致。履歴の行は追加しない', async () => {
      await inTx(owner, async () => {
        const f = await fixture(owner);
        const p = await f.project();
        const u = await anonymizedUser();
        const memo = `山田太郎さんに確認\n${PLANNED}山田太郎\n${ACTUAL}ﾔﾏﾀﾞ 太郎\n${ACTUAL}佐藤`;
        const t = await task(f, p, memo);
        const deleted = await task(f, p, `${PLANNED}山田太郎`);
        await owner.query(`UPDATE tasks SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [
          deleted,
          f.userId,
        ]);
        const untouched = await task(f, p, '山田太郎だけの本文');
        const h = await history(f, p, {
          field: 'memo',
          oldValue: `${PLANNED}山田太郎`,
          newValue: memo,
        });
        const nameHist = await history(f, p, {
          field: 'name',
          oldValue: `${PLANNED}山田太郎`,
          newValue: null,
        });
        const histBefore = await owner.query(`SELECT count(*) AS n FROM change_histories`);
        const r = await run([u.id, ['山田太郎', 'ヤマダ 太郎'], '匿名化の後始末', false]);
        expect(r.rows[0]?.n).toBe(3); // タスク 2（削除済みを含む）＋履歴 1
        const row = await owner.query<{ memo: string; version: number }>(
          `SELECT memo, version FROM tasks WHERE id = $1`,
          [t],
        );
        expect(row.rows[0]?.memo).toBe(
          `山田太郎さんに確認\n${PLANNED}${u.displayName}\n${ACTUAL}${u.displayName}\n${ACTUAL}佐藤`,
        );
        expect(row.rows[0]?.version).toBe(2);
        const del = await owner.query<{ memo: string }>(`SELECT memo FROM tasks WHERE id = $1`, [
          deleted,
        ]);
        expect(del.rows[0]?.memo).toBe(`${PLANNED}${u.displayName}`);
        const un = await owner.query<{ memo: string; version: number }>(
          `SELECT memo, version FROM tasks WHERE id = $1`,
          [untouched],
        );
        expect(un.rows[0]).toMatchObject({ memo: '山田太郎だけの本文', version: 1 });
        const hs = await owner.query<{ id: string; old_value: string; new_value: string }>(
          `SELECT id, old_value, new_value FROM change_histories WHERE id = ANY($1::bigint[])`,
          [[h, nameHist]],
        );
        const hById = new Map(hs.rows.map((x) => [Number(x.id), x]));
        expect(hById.get(h)?.old_value).toBe(`${PLANNED}${u.displayName}`);
        expect(hById.get(h)?.new_value).toContain(`${ACTUAL}${u.displayName}`);
        // field_name が memo でない行は対象外
        expect(hById.get(nameHist)?.old_value).toBe(`${PLANNED}山田太郎`);
        const histAfter = await owner.query(`SELECT count(*) AS n FROM change_histories`);
        expect(histAfter.rows[0]).toEqual(histBefore.rows[0]);
        const audit = await owner.query<{ detail: Record<string, unknown> }>(
          `SELECT detail FROM audit_logs WHERE action = 'ops.replace_name' AND target_id = $1`,
          [u.id],
        );
        expect(audit.rows).toHaveLength(1);
        expect(audit.rows[0]?.detail).toMatchObject({
          executedBy: 'app_owner',
          reason: '匿名化の後始末',
          nameCount: 2,
          taskRows: 2,
          historyRows: 1,
        });
        expect(JSON.stringify(audit.rows)).not.toContain('山田');
        expect(JSON.stringify(audit.rows)).not.toContain(u.displayName);
        // 2 回目は変わる行がない
        const again = await run([u.id, ['山田太郎'], '再実行', false]);
        expect(again.rows[0]?.n).toBe(0);
      });
    });

    it('変更番号が進む（画面の /sync に届く）', async () => {
      await inTx(owner, async () => {
        const f = await fixture(owner);
        const p = await f.project();
        const u = await anonymizedUser();
        const t = await task(f, p, `${PLANNED}田中`);
        const q = `SELECT change_no FROM tasks WHERE id = $1`;
        const before = await owner.query<{ change_no: string }>(q, [t]);
        await run([u.id, ['田中'], '後始末', false]);
        const after = await owner.query<{ change_no: string }>(q, [t]);
        expect(Number(after.rows[0]?.change_no)).toBeGreaterThan(Number(before.rows[0]?.change_no));
      });
    });

    it('末尾が全角空白・タブ・CR（CRLF の改行）の行も一致して置き換わり、確認の実行の件数にも出る（0009。RV7-002）', async () => {
      await inTx(owner, async () => {
        const f = await fixture(owner);
        const p = await f.project();
        const u = await anonymizedUser();
        const memo = `${PLANNED}山田太郎\u3000\r\n${ACTUAL}山田太郎\t\r\n${ACTUAL}\u3000山田太郎\r\n本文`;
        const t = await task(f, p, memo);
        const dry = await run([u.id, ['山田太郎', '山田太郎\u3000'], '確認', true]);
        expect(dry.rows[0]?.n).toBe(1);
        const done = await run([u.id, ['山田太郎'], '後始末', false]);
        expect(done.rows[0]?.n).toBe(1);
        const row = await owner.query<{ memo: string }>(`SELECT memo FROM tasks WHERE id = $1`, [
          t,
        ]);
        // 置き換えた行は名前だけになる（行末の CR は、名前の側の空白として除かれる）。本文の行は変えない。
        expect(row.rows[0]?.memo).toBe(
          `${PLANNED}${u.displayName}\n${ACTUAL}${u.displayName}\n${ACTUAL}${u.displayName}\n本文`,
        );
      });
    });

    it('検査：理由・名前の数と長さ・NULL は 22023、存在しない利用者は P0002、匿名化前は 22023。境界は通る', async () => {
      await inTx(owner, async () => {
        const f = await fixture(owner); // f.userId は匿名化していない利用者
        const u = await anonymizedUser();
        const fail = (p: unknown[]) =>
          asOps(() => failCode(owner, `SELECT ops_replace_name_in_memos($1, $2, $3, $4)`, p));
        const names = (n: number) => Array.from({ length: n }, (_, i) => `n${i}`);
        expect(await fail([u.id, ['a'], '', true])).toBe('22023');
        expect(await fail([u.id, ['a'], 'x'.repeat(501), true])).toBe('22023');
        expect(await fail([u.id, null, 'x', true])).toBe('22023');
        expect(await fail([u.id, [], 'x', true])).toBe('22023');
        expect(await fail([u.id, names(21), 'x', true])).toBe('22023');
        expect(await fail([u.id, ['  '], 'x', true])).toBe('22023');
        expect(await fail([u.id, ['x'.repeat(101)], 'x', true])).toBe('22023');
        expect(await fail([u.id, ['a', null], 'x', true])).toBe('22023');
        expect(await fail([randomUUID(), ['a'], 'x', true])).toBe('P0002');
        expect(await fail([f.userId, ['a'], 'x', true])).toBe('22023'); // 匿名化前
        expect(await fail([u.id, names(20), 'x'.repeat(500), true])).toBe('no-error');
        expect(await fail([u.id, ['x'.repeat(100)], 'x', true])).toBe('no-error');
      });
    });

    it('実行できるのは app_ops だけ（app_user・app_bootstrap は 42501）。補助関数は app_ops から直接呼べない', async () => {
      const sql = `SELECT ops_replace_name_in_memos($1, ARRAY['a'], 'x', true)`;
      await inTx(owner, async () => {
        await owner.query('SET LOCAL ROLE app_bootstrap');
        expect(await failCode(owner, sql, [randomUUID()])).toBe('42501');
        await owner.query('RESET ROLE');
        await owner.query('SET LOCAL ROLE app_ops');
        expect(await failCode(owner, `SELECT ops_replace_origin_names('x', ARRAY['a'], 'b')`)).toBe(
          '42501',
        );
        await owner.query('RESET ROLE');
      });
      await inTx(app, async () => {
        expect(await failCode(app, sql, [randomUUID()])).toBe('42501');
      });
    });
  });
});

describe('withWriteTransaction（実 DB）', () => {
  it('他の書き込みがロックを持っていれば、3 秒待って SERVICE_BUSY になる（SQLSTATE 55P03 の判定）', async () => {
    const prismaA = createPrismaClient({ databaseUrl: appUrl, poolMax: 2 });
    const prismaB = createPrismaClient({ databaseUrl: appUrl, poolMax: 2 });
    try {
      const runA = createWriteTransaction(prismaA);
      const runB = createWriteTransaction(prismaB);
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      let acquired: () => void = () => undefined;
      const hasLock = new Promise<void>((resolve) => (acquired = resolve));

      const a = runA(async () => {
        acquired();
        await held;
      });
      await hasLock;

      const started = Date.now();
      const err = await runB(() => Promise.resolve()).then(
        () => undefined,
        (e: unknown) => e,
      );
      const elapsed = Date.now() - started;
      release();
      await a;

      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({
        code: 'SERVICE_BUSY',
        retryAfterSeconds: WRITE_LIMITS.retryAfterSeconds,
      });
      expect(elapsed).toBeGreaterThanOrEqual(WRITE_LIMITS.lockTimeoutMs - 300);
      expect(elapsed).toBeLessThan(WRITE_LIMITS.lockTimeoutMs + 3000);
    } finally {
      await prismaA.$disconnect();
      await prismaB.$disconnect();
    }
  }, 20_000);

  it('通常の書き込みは直列に実行され、失敗すると全体を取り消す（Prisma 経由で変更番号が付く）', async () => {
    const prisma = createPrismaClient({ databaseUrl: appUrl, poolMax: 2 });
    try {
      const run = createWriteTransaction(prisma);
      const name = `区分${randomUUID()}`;
      const sentinel = new Error('rollback');
      let changeNo = 0n;
      await expect(
        run(async (tx) => {
          const c = await tx.category.create({ data: { name, sortOrder: 99 } });
          changeNo = c.changeNo;
          throw sentinel;
        }),
      ).rejects.toBe(sentinel);
      expect(changeNo).toBeGreaterThan(0n);
      expect(await prisma.category.count({ where: { name } })).toBe(0);
    } finally {
      await prisma.$disconnect();
    }
  });
});

describe('レビュー指摘への対応（RV0-002・006・014、SEC-039・043）', () => {
  it('すべての外部キーは ON UPDATE RESTRICT（参照先の更新が連鎖して行を書き換えない）', async () => {
    const r = await owner.query<{ conname: string; confupdtype: string }>(
      `SELECT conname, confupdtype FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`,
    );
    expect(r.rows.length).toBeGreaterThanOrEqual(28);
    for (const row of r.rows) expect(row.confupdtype, row.conname).toBe('r');
  });

  it('processes.project_id の UPDATE は、所属タスクがあれば 23503 で拒否される（tasks.project_id が連鎖で変わらない）', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p1 = await f.project();
      const p2 = await f.project();
      const proc = await owner.query<{ id: string }>(
        `INSERT INTO processes (project_id, name, sort_order) VALUES ($1, '設計', 1) RETURNING id`,
        [p1],
      );
      await owner.query(insertTask, [p1, proc.rows[0]?.id, f.statusId, f.userId, 0]);
      expect(
        await failCode(owner, `UPDATE processes SET project_id = $1 WHERE id = $2`, [
          p2,
          proc.rows[0]?.id,
        ]),
      ).toBe('23503');
      const t = await owner.query<{ project_id: string }>(
        `SELECT project_id FROM tasks WHERE process_id = $1`,
        [proc.rows[0]?.id],
      );
      expect(t.rows[0]?.project_id).toBe(p1);
    });
  });

  it('app_user は主キー（id）を変更できない（42501）。追記専用の表の参照が切れない', async () => {
    await inTx(app, async () => {
      const u = await app.query<{ id: string }>(`SELECT id FROM users LIMIT 1`);
      if (u.rows[0]) {
        expect(
          await failCode(app, `UPDATE users SET id = gen_random_uuid() WHERE id = $1`, [
            u.rows[0].id,
          ]),
        ).toBe('42501');
      }
      const p = await app.query<{ id: string }>(`SELECT id FROM categories LIMIT 1`);
      expect(
        await failCode(app, `UPDATE categories SET id = gen_random_uuid() WHERE id = $1`, [
          p.rows[0]?.id,
        ]),
      ).toBe('42501');
    });
  });

  it('id を変更するトリガーが、uuid の主キーを持つ 8 表すべてにある。id 以外の更新は妨げない', async () => {
    const r = await owner.query<{ tgrelid: string }>(
      `SELECT tgrelid::regclass::text AS tgrelid FROM pg_trigger WHERE tgname LIKE 'trg_%_forbid_id_update'`,
    );
    expect(r.rows.map((x) => x.tgrelid).sort()).toEqual(
      [
        'categories',
        'csv_imports',
        'notices',
        'processes',
        'projects',
        'statuses',
        'tasks',
        'users',
      ].sort(),
    );
    await inTx(app, async () => {
      await app.query(`UPDATE categories SET sort_order = sort_order WHERE false`);
      const c = await app.query<{ id: string }>(`SELECT id FROM categories LIMIT 1`);
      await app.query(`UPDATE categories SET sort_order = sort_order + 1 WHERE id = $1`, [
        c.rows[0]?.id,
      ]);
    });
  });

  it('processes.name は空文字を拒否する（23514）', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      expect(
        await failCode(
          owner,
          `INSERT INTO processes (project_id, name, sort_order) VALUES ($1, '', 1)`,
          [p],
        ),
      ).toBe('23514');
    });
  });

  it('app_owner の既定の権限：今後作る関数に PUBLIC の EXECUTE が付かない（pg_default_acl）', async () => {
    const r = await owner.query<{ defaclacl: string }>(
      `SELECT d.defaclacl::text AS defaclacl FROM pg_default_acl d
       WHERE d.defaclrole = 'app_owner'::regrole AND d.defaclobjtype = 'f' AND d.defaclnamespace = 0`,
    );
    expect(r.rowCount).toBe(1);
    // 既定の ACL に PUBLIC（空の被付与者）の EXECUTE がない：所有者だけ
    expect(r.rows[0]?.defaclacl).toBe('{app_owner=X/app_owner}');
    await inTx(owner, async () => {
      await owner.query(
        `CREATE FUNCTION public.tmp_default_acl_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
      );
      const acl = await owner.query<{ pub: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.proname = 'tmp_default_acl_probe'`,
      );
      expect(acl.rows[0]?.pub).toBe(false);
    });
  });

  it('public スキーマのすべての関数（SECURITY DEFINER に限らない）で、PUBLIC に EXECUTE がない', async () => {
    const r = await owner.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                     WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')`,
    );
    expect(r.rows.map((x) => x.proname)).toEqual([]);
  });

  it('最初の管理者の表示名：前後の空白（全角を含む）を除き、予約の接頭辞・空・51 文字は拒否', async () => {
    const hash =
      '$argon2id$v=19$m=65536,t=3,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g';
    const code = Buffer.alloc(32, 7);
    await inTx(owner, async () => {
      await owner.query(`UPDATE users SET is_active = false WHERE role = 'admin'`);
      await owner.query(`SET LOCAL ROLE app_bootstrap`);
      const call = 'SELECT ops_create_first_admin($1, $2, $3, $4)';
      expect(await failCode(owner, call, ['boot-n1', '匿名化済み-0001', hash, code])).toBe('P0001');
      expect(await failCode(owner, call, ['boot-n2', '\u3000 \u3000', hash, code])).toBe('P0001');
      expect(await failCode(owner, call, ['boot-n3', 'あ'.repeat(51), hash, code])).toBe('P0001');
      const ok = await owner.query<{ id: string }>(`${call} AS id`, [
        'boot-n4',
        '\u3000管理者 ',
        hash,
        code,
      ]);
      await owner.query('RESET ROLE');
      const u = await owner.query<{ display_name: string }>(
        `SELECT display_name FROM users WHERE id = $1`,
        [ok.rows[0]?.id],
      );
      expect(u.rows[0]?.display_name).toBe('管理者');
    });
  });
});

describe('設計 v0.5 の追加（SEC-040・実績日時の範囲）', () => {
  it('change_histories.occurred_at は DB の時刻に固定される（過去の日時を入れられない）', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      const r = await owner.query<{ occurred_at: Date }>(
        `INSERT INTO change_histories (batch_id, entity_type, entity_id, project_id, operation, actor_id, occurred_at)
         VALUES ($1, 'task', $1, $2, 'create', $3, '2001-01-01') RETURNING occurred_at`,
        [randomUUID(), p, f.userId],
      );
      expect(Math.abs(Date.now() - (r.rows[0]?.occurred_at.getTime() ?? 0))).toBeLessThan(60_000);
    });
  });

  it('変更履歴の発生日時の固定トリガーが実在する', async () => {
    const r = await owner.query(
      `SELECT 1 FROM pg_trigger WHERE tgname = 'trg_change_histories_occurred_at'`,
    );
    expect(r.rowCount).toBe(1);
  });

  it('実績日時は日本時間の 2000-01-01 00:00〜2099-12-31 23:59（23514）', async () => {
    await inTx(owner, async () => {
      const f = await fixture(owner);
      const p = await f.project();
      const q = (v: string) =>
        `INSERT INTO tasks (project_id, name, status_id, sort_key, created_by, updated_by, actual_start_at)
         VALUES ($1, 't', $2, 'a0', $3, $3, '${v}')`;
      const args = [p, f.statusId, f.userId];
      await owner.query(q('2000-01-01 00:00+09'), args);
      await owner.query(q('2099-12-31 23:59+09'), args);
      expect(await failCode(owner, q('1999-12-31 23:59+09'), args)).toBe('23514');
      expect(await failCode(owner, q('2100-01-01 00:00+09'), args)).toBe('23514');
    });
  });
});
