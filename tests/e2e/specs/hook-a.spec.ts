/**
 * RVT7-001 の確認（1/2）：各試験の前に、ログインの回数制限が消える fixture（auto）が動くことを、
 * 2 つのファイルにまたがって確かめる。ここ（1 本目のファイル）は、わざと回数制限の行を残して終わる。
 */
import { sql } from '../support/db.js';
import { expect, test } from '../fixtures/index.js';

test('[HOOK-1] 1 本目のファイル：前の行は消えており、次のファイルのために行を残す', async () => {
  expect(await sql(`SELECT 1 FROM login_throttles`)).toHaveLength(0);
  await sql(
    `INSERT INTO login_throttles (login_key, failed_count, last_failed_at, updated_at)
     VALUES (repeat('a', 64), 3, now(), now())`,
  );
  expect(await sql(`SELECT 1 FROM login_throttles`)).toHaveLength(1);
});
