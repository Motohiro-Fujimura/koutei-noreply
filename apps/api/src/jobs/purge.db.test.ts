/**
 * 定期処理 purge の結合試験（DES-067、SEC-101 ①）。試験用 DB（koutei_test）で、実際の削除の条件を確かめる。
 * 実行：pnpm --filter @app/api test:db
 *  - owner（app_owner）で、期限切れ・期限内の行を作る。削除は app_user の接続（実行時と同じ権限）で行う。
 *  - 履歴・監査ログは削除関数 purge_expired_*()（EXECUTE だけ）を使う。古い行は、occurred_at を固定するトリガーを
 *    試験の中だけ止めて作る（作った古い行は、この試験の purge で消える）。
 * 安全のため、データベース名に "test" を含まない場合は実行しない。
 */
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPrismaClient, type PrismaClient } from '../db/client.js';
import { createJobLock, runPurge } from './purge.js';

const ownerUrl = process.env['MIGRATION_DATABASE_URL'] ?? '';
const appUrl = process.env['DATABASE_URL'] ?? '';

let owner: pg.Client;
let prisma: PrismaClient;
let userId: string;

const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const run = (targets: Parameters<typeof runPurge>[0]['targets']) =>
  runPurge({ prisma, lock: createJobLock(appUrl), logger: logger(), targets });

beforeAll(async () => {
  if (!ownerUrl || !appUrl) {
    throw new Error('scripts/with-test-db.mjs 経由で実行してください（pnpm test:db）');
  }
  for (const url of [ownerUrl, appUrl]) {
    const name = new URL(url).pathname.replace(/^\//, '');
    if (!name.includes('test'))
      throw new Error(`試験用ではないデータベースには実行できません（${name}）`);
  }
  owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  prisma = createPrismaClient({ databaseUrl: appUrl, poolMax: 2 });
  const u = await owner.query<{ id: string }>(
    `INSERT INTO users (login_id, display_name, role, password_hash)
     VALUES ($1, $2, 'member', 'x') RETURNING id`,
    // この利用者は消さずに残るため、UUID 全体で一意にする（BUG-003）
    [`pg-${randomUUID()}`, `定期${randomUUID()}`],
  );
  userId = u.rows[0]?.id as string;
});

afterAll(async () => {
  await owner.end();
  await prisma.$disconnect();
});

async function exists(sql: string, id: unknown): Promise<boolean> {
  const r = await owner.query(sql, [id]);
  return (r.rowCount ?? 0) > 0;
}

describe('セッション（期限切れ・60分の無操作）', () => {
  it('絶対期限切れ・60分を超える無操作だけを消し、有効なものは残す', async () => {
    const mk = async (createdAgo: string, activityAgo: string, expiresIn: string) => {
      const id = randomBytes(32);
      await owner.query(
        `INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, last_activity_at, absolute_expires_at)
         VALUES ($1, $2, 'c', now() - $3::interval, now() - $4::interval, now() + $5::interval)`,
        [id, userId, createdAgo, activityAgo, expiresIn],
      );
      return id;
    };
    const valid = await mk('10 minutes', '1 minute', '11 hours');
    const edge = await mk('2 hours', '59 minutes', '10 hours'); // 60分に届かない
    const idle = await mk('3 hours', '61 minutes', '9 hours');
    const absolute = await mk('13 hours', '1 minute', '-1 hour');
    const r = await run(['sessions']);
    expect(r.status).toBe('done');
    const q = 'SELECT 1 FROM sessions WHERE id_hash = $1';
    expect(await exists(q, valid)).toBe(true);
    expect(await exists(q, edge)).toBe(true);
    expect(await exists(q, idle)).toBe(false);
    expect(await exists(q, absolute)).toBe(false);
    await owner.query('DELETE FROM sessions WHERE id_hash = ANY($1)', [[valid, edge]]);
  });
});

describe('ログイン試行（24時間・ロック中は残す）', () => {
  it('最後の更新から24時間を過ぎた行を消す。ロック中の行は、古くても消さない', async () => {
    const mk = async (updatedAgo: string, lockedUntil: string | null) => {
      const key = randomBytes(32).toString('hex');
      await owner.query(
        `INSERT INTO login_throttles (login_key, failed_count, locked_until, last_failed_at, updated_at)
         VALUES ($1, 3, ${lockedUntil === null ? 'NULL' : `now() + interval '${lockedUntil}'`}, now() - $2::interval, now() - $2::interval)`,
        [key, updatedAgo],
      );
      return key;
    };
    const old = await mk('25 hours', null);
    const oldExpiredLock = await mk('26 hours', '-25 hours');
    const oldStillLocked = await mk('25 hours', '10 minutes');
    const recent = await mk('23 hours', null);
    await run(['login_throttles']);
    const q = 'SELECT 1 FROM login_throttles WHERE login_key = $1';
    expect(await exists(q, old)).toBe(false);
    expect(await exists(q, oldExpiredLock)).toBe(false);
    expect(await exists(q, oldStillLocked)).toBe(true);
    expect(await exists(q, recent)).toBe(true);
    await owner.query('DELETE FROM login_throttles WHERE login_key = ANY($1)', [
      [oldStillLocked, recent],
    ]);
  });
});

describe('取り込みの一時データ（状態によらず期限で削除。SEC-101 ①）', () => {
  it('期限切れは、検査済み・確定済み・破棄済みのすべてを消し、行も一緒に消える。期限内は残す', async () => {
    const mk = async (status: string, expiresIn: string) => {
      const r = await owner.query<{ id: string }>(
        `INSERT INTO csv_imports (created_by, file_name, file_sha256, encoding, status, total_rows, summary, expires_at)
         VALUES ($1, 'a.csv', $2, 'UTF-8', $3::import_status, 1, '{}'::jsonb, now() + $4::interval) RETURNING id`,
        [userId, 'a'.repeat(64), status, expiresIn],
      );
      const id = r.rows[0]?.id as string;
      await owner.query(
        `INSERT INTO csv_import_rows (import_id, row_no, data) VALUES ($1, 1, '{"memo":"x"}'::jsonb)`,
        [id],
      );
      return id;
    };
    const expired: string[] = [];
    for (const status of ['validated', 'committed', 'discarded']) {
      expired.push(await mk(status, '-1 minute'));
    }
    const live = await mk('validated', '1 hour');
    const liveCommitted = await mk('committed', '23 hours');
    const r = await run(['csv_imports']);
    expect(r.status).toBe('done');
    for (const id of expired) {
      expect(await exists('SELECT 1 FROM csv_imports WHERE id = $1', id)).toBe(false);
      expect(await exists('SELECT 1 FROM csv_import_rows WHERE import_id = $1', id)).toBe(false);
    }
    for (const id of [live, liveCommitted]) {
      expect(await exists('SELECT 1 FROM csv_imports WHERE id = $1', id)).toBe(true);
      expect(await exists('SELECT 1 FROM csv_import_rows WHERE import_id = $1', id)).toBe(true);
    }
    await owner.query('DELETE FROM csv_imports WHERE id = ANY($1)', [[live, liveCommitted]]);
  });
});

describe('お知らせ（表示の終了から1年）', () => {
  it('終了から1年を過ぎたものだけを消す', async () => {
    const mk = async (untilAgo: string) => {
      const r = await owner.query<{ id: string }>(
        `INSERT INTO notices (body, display_from, display_until, created_by)
         VALUES ('試験', now() - $1::interval - interval '1 day', now() - $1::interval, $2) RETURNING id`,
        [untilAgo, userId],
      );
      return r.rows[0]?.id as string;
    };
    const old = await mk('13 months');
    const recent = await mk('11 months');
    await run(['notices']);
    expect(await exists('SELECT 1 FROM notices WHERE id = $1', old)).toBe(false);
    expect(await exists('SELECT 1 FROM notices WHERE id = $1', recent)).toBe(true);
    await owner.query('DELETE FROM notices WHERE id = $1', [recent]);
  });
});

describe('変更履歴（5年）・監査ログ（1年）：削除関数を使う', () => {
  /** occurred_at を固定するトリガーを、このトランザクションの中だけ止めて古い行を作る。 */
  async function insertOld(
    table: 'audit_logs' | 'change_histories',
    trigger: string,
    insert: () => Promise<void>,
  ): Promise<void> {
    await owner.query('BEGIN');
    try {
      await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
      await insert();
      await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
      await owner.query('COMMIT');
    } catch (e) {
      await owner.query('ROLLBACK');
      throw e;
    }
  }

  it('監査ログは1年より前だけを消す', async () => {
    const marker = `purge-${randomUUID().slice(0, 8)}`;
    await insertOld('audit_logs', 'trg_audit_logs_occurred_at', async () => {
      await owner.query(
        `INSERT INTO audit_logs (action, result, reason_code, occurred_at) VALUES
           ('auth.logout', 'success', $1, now() - interval '13 months'),
           ('auth.logout', 'success', $1, now() - interval '11 months')`,
        [marker],
      );
    });
    const r = await run(['audit_logs']);
    expect(r.status).toBe('done');
    const left = await owner.query(
      `SELECT count(*)::int AS n FROM audit_logs WHERE reason_code = $1`,
      [marker],
    );
    expect(left.rows[0]).toEqual({ n: 1 }); // 11か月前の1件は残る（追記専用のため試験の後も残る）
  });

  it('変更履歴は5年より前だけを消す', async () => {
    const category = await owner.query<{ id: string }>(`SELECT id FROM categories LIMIT 1`);
    const project = await owner.query<{ id: string }>(
      `INSERT INTO projects (name, category_id) VALUES ($1, $2) RETURNING id`,
      [`P-${randomUUID()}`, category.rows[0]?.id],
    );
    const projectId = project.rows[0]?.id as string;
    const batch = randomUUID();
    await insertOld('change_histories', 'trg_change_histories_occurred_at', async () => {
      await owner.query(
        `INSERT INTO change_histories (batch_id, entity_type, entity_id, project_id, operation, actor_id, occurred_at)
         VALUES ($1, 'task', $2, $3, 'create', $4, now() - interval '61 months'),
                ($1, 'task', $5, $3, 'create', $4, now() - interval '59 months')`,
        [batch, randomUUID(), projectId, userId, randomUUID()],
      );
    });
    await run(['change_histories']);
    const left = await owner.query(
      `SELECT count(*)::int AS n FROM change_histories WHERE batch_id = $1`,
      [batch],
    );
    expect(left.rows[0]).toEqual({ n: 1 });
  });
});

describe('重複起動の防止（advisory lock）', () => {
  it('ほかの実行がロックを持っている間は、何も削除せず skipped。解放後は実行できる', async () => {
    const expiredId = await owner
      .query<{ id: string }>(
        `INSERT INTO csv_imports (created_by, file_name, file_sha256, encoding, total_rows, summary, expires_at)
         VALUES ($1, 'b.csv', $2, 'UTF-8', 0, '{}'::jsonb, now() - interval '1 minute') RETURNING id`,
        [userId, 'b'.repeat(64)],
      )
      .then((r) => r.rows[0]?.id as string);
    const holder = createJobLock(appUrl);
    expect(await holder.tryAcquire()).toBe(true);
    try {
      const skipped = await run(['csv_imports']);
      expect(skipped).toEqual({ status: 'skipped', reason: 'locked' });
      expect(await exists('SELECT 1 FROM csv_imports WHERE id = $1', expiredId)).toBe(true);
    } finally {
      await holder.release();
    }
    const done = await run(['csv_imports']);
    expect(done.status).toBe('done');
    expect(await exists('SELECT 1 FROM csv_imports WHERE id = $1', expiredId)).toBe(false);
  });

  it('app_user の権限だけで動く（purge の関数以外で履歴・監査ログを直接は消せない）', async () => {
    await expect(
      prisma.$executeRaw`DELETE FROM audit_logs WHERE occurred_at < now() - interval '1 year'`,
    ).rejects.toThrow();
  });
});
