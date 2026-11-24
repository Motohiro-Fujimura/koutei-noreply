/**
 * 運用 CLI のコマンドと DB の関数をつなぐ結合試験（引数の型の変換：uuid・bigint・text[]・bytea が実際に通ること）。
 * DB の関数そのものの詳細な試験は db/schema.db.test.ts。ここでは CLI から呼んで動くことだけを確かめる。
 * 書き込みは、各試験の最後に必ずロールバックするトランザクションの中で行う。
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOpsCommand, type OpsDeps } from './commands.js';

const ownerUrl = process.env['MIGRATION_DATABASE_URL'] ?? '';
let owner: pg.Client;

beforeAll(async () => {
  if (!ownerUrl) throw new Error('scripts/with-test-db.mjs 経由で実行してください（pnpm test:db）');
  const name = new URL(ownerUrl).pathname.replace(/^\//, '');
  if (!name.includes('test'))
    throw new Error(`試験用ではないデータベースには実行できません（${name}）`);
  owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
});
afterAll(async () => {
  await owner.end();
});

type Extra = Partial<Pick<OpsDeps, 'readSecret' | 'hashPassword' | 'passwordErrors'>>;
async function inTx(
  fn: (
    run: (argv: string[], extra?: Extra) => Promise<{ code: number; out: string }>,
  ) => Promise<void>,
) {
  await owner.query('BEGIN');
  try {
    await fn(async (argv, extra = {}) => {
      const out: string[] = [];
      const code = await runOpsCommand(argv, {
        query: async (sql, params) => {
          // DB が拒否しても、試験のトランザクションを続けられるようにする。
          await owner.query('SAVEPOINT cli');
          try {
            return await owner.query(sql, params);
          } catch (e) {
            await owner.query('ROLLBACK TO SAVEPOINT cli');
            throw e;
          }
        },
        out: (t) => out.push(t),
        ...extra,
      });
      return { code, out: out.join('') };
    });
  } finally {
    await owner.query('ROLLBACK');
  }
}

async function user(opts: { role: string; anonymized?: boolean; enrolled?: boolean }) {
  const id = randomUUID();
  await owner.query(
    `INSERT INTO users (id, login_id, display_name, role, is_active, password_hash, anonymized_at,
                        totp_secret_enc, totp_enrolled_at)
     VALUES ($1, $2, $3, $4::user_role, $5, 'x', $6, $7, $8)`,
    [
      id,
      // UUID 全体で一意にする（一部だけだと、試験用 DB に残った匿名化済み-0001 などと重なりうる。BUG-003）
      `cli-${id}`,
      opts.anonymized ? `匿名化済み-${id}` : `cli${id}`,
      opts.role,
      !opts.anonymized,
      opts.anonymized ? new Date() : null,
      opts.enrolled ? Buffer.alloc(50, 1) : null,
      opts.enrolled ? new Date() : null,
    ],
  );
  return id;
}

describe('ops CLI → DB の関数', () => {
  it('redact-history：履歴の値を伏せ字にする。存在しない行 ID は失敗（1）', async () => {
    await inTx(async (run) => {
      const u = await user({ role: 'member' });
      const cat = await owner.query<{ id: string }>(`SELECT id FROM categories LIMIT 1`);
      const p = await owner.query<{ id: string }>(
        `INSERT INTO projects (name, category_id) VALUES ($1, $2) RETURNING id`,
        [`P-${randomUUID()}`, cat.rows[0]?.id],
      );
      const h = await owner.query<{ id: string }>(
        `INSERT INTO change_histories (batch_id, entity_type, entity_id, project_id, operation, field_name, old_value, new_value, actor_id)
         VALUES ($1, 'task', $1, $2, 'update', 'memo', 'パスワードは秘密', '別の文', $3) RETURNING id`,
        [randomUUID(), p.rows[0]?.id, u],
      );
      const id = String(h.rows[0]?.id);
      const ok = await run(['redact-history', '--id', id, '--reason', '利用者の依頼']);
      expect(ok.code, ok.out).toBe(0);
      const row = await owner.query(
        `SELECT old_value, new_value FROM change_histories WHERE id = $1`,
        [id],
      );
      expect(row.rows[0]).toEqual({
        old_value: '（管理者が伏せ字にしました）',
        new_value: '（管理者が伏せ字にしました）',
      });
      const missing = await run(['redact-history', '--id', '999999999', '--reason', 'x']);
      expect(missing.code).toBe(1);
    });
  });

  it('replace-name：既定は確認の実行で何も変えず、--execute で置き換える。匿名化前の利用者は失敗（1）', async () => {
    await inTx(async (run) => {
      const anon = await user({ role: 'member', anonymized: true });
      const live = await user({ role: 'member' });
      const cat = await owner.query<{ id: string }>(`SELECT id FROM categories LIMIT 1`);
      const st = await owner.query<{ id: string }>(`SELECT id FROM statuses LIMIT 1`);
      const p = await owner.query<{ id: string }>(
        `INSERT INTO projects (name, category_id) VALUES ($1, $2) RETURNING id`,
        [`P-${randomUUID()}`, cat.rows[0]?.id],
      );
      const t = await owner.query<{ id: string }>(
        `INSERT INTO tasks (project_id, name, status_id, sort_key, created_by, updated_by, memo)
         VALUES ($1, 't', $2, 'a0', $3, $3, '移行元の予定担当者：旧姓 花子') RETURNING id`,
        [p.rows[0]?.id, st.rows[0]?.id, live],
      );
      const memo = () =>
        owner.query<{ memo: string }>(`SELECT memo FROM tasks WHERE id = $1`, [t.rows[0]?.id]);
      // 元の名前は引数でなく、画面に出さない入力（readSecret）で渡す
      const names = () => {
        const queue = ['旧姓 花子', ''];
        return { readSecret: () => Promise.resolve(queue.shift() ?? '') };
      };
      const dry = await run(['replace-name', '--user', anon, '--reason', '匿名化'], names());
      expect(dry.code, dry.out).toBe(0);
      expect(dry.out).toContain('1 行');
      expect((await memo()).rows[0]?.memo).toBe('移行元の予定担当者：旧姓 花子');
      const done = await run(
        ['replace-name', '--user', anon, '--reason', '匿名化', '--execute'],
        names(),
      );
      expect(done.code, done.out).toBe(0);
      expect((await memo()).rows[0]?.memo).toMatch(/^移行元の予定担当者：匿名化済み-/);
      const notAnon = await run(['replace-name', '--user', live, '--reason', 'r'], {
        readSecret: (() => {
          const queue = ['x', ''];
          return () => Promise.resolve(queue.shift() ?? '');
        })(),
      });
      expect(notAnon.code).toBe(1);
      expect(notAnon.out).toContain('匿名化されていません');
    });
  });

  it('reset-mfa：登録コードの SHA-256（印つき）を保存し、平文は出力にだけある。ほかに登録済みの管理者がいれば失敗（1）', async () => {
    await inTx(async (run) => {
      await owner.query(`UPDATE users SET is_active = false WHERE role = 'admin'`);
      const target = await user({ role: 'admin', enrolled: true });
      const other = await user({ role: 'admin', enrolled: true });
      const blocked = await run(['reset-mfa', '--user', target, '--reason', '端末の紛失']);
      expect(blocked.code).toBe(1);
      expect(blocked.out).not.toMatch(/[A-Z2-9]{4}-[A-Z2-9]{4}-/);
      await owner.query(`UPDATE users SET totp_enrolled_at = NULL WHERE id = $1`, [other]);
      const ok = await run(['reset-mfa', '--user', target, '--reason', '端末の紛失']);
      expect(ok.code, ok.out).toBe(0);
      expect(ok.out).toMatch(/(?:[A-Z2-9]{4}-){6}[A-Z2-9]{2}/);
      const row = await owner.query<{ h: Buffer | null; e: Date | null }>(
        `SELECT mfa_enroll_code_hash AS h, totp_enrolled_at AS e FROM users WHERE id = $1`,
        [target],
      );
      expect(row.rows[0]?.h?.length).toBe(33); // 印 0x01 + SHA-256（SEC-107）
      expect(row.rows[0]?.h?.[0]).toBe(1);
      expect(row.rows[0]?.e).toBeNull();
    });
  });

  it('bootstrap-admin：有効な管理者がいないときだけ作成できる（パスワードのハッシュと登録コードの SHA-256 が保存される）', async () => {
    await inTx(async (run) => {
      const loginId = `boot-${randomUUID().slice(0, 8)}`;
      const argv = ['bootstrap-admin', '--login-id', loginId, '--display-name', '最初の管理者'];
      const secrets = {
        readSecret: () => Promise.resolve('Initial-Passw0rd-2026'),
        hashPassword: () => Promise.resolve('$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA'),
        passwordErrors: () => Promise.resolve([]),
      };
      const blocked = await run(argv, secrets);
      expect(blocked.code).toBe(1); // 試験用 DB には有効な管理者がいる
      await owner.query(`UPDATE users SET is_active = false WHERE role = 'admin'`);
      const ok = await run(argv, secrets);
      expect(ok.code, ok.out).toBe(0);
      const row = await owner.query<{ role: string; must: boolean; h: Buffer }>(
        `SELECT role, must_change_password AS must, mfa_enroll_code_hash AS h FROM users WHERE login_id = $1`,
        [loginId],
      );
      expect(row.rows[0]).toMatchObject({ role: 'admin', must: true });
      expect(row.rows[0]?.h.length).toBe(33);
    });
  });
});
