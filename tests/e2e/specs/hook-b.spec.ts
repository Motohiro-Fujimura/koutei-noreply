/** RVT7-001 の確認（2/2）：2 本目のファイルでも、前のファイルが残した回数制限の行が消えてから始まる。 */
import { sql } from '../support/db.js';
import { expect, test } from '../fixtures/index.js';

test('[HOOK-2] 2 本目のファイル：前のファイルが残した回数制限の行が消えている', async () => {
  expect(await sql(`SELECT 1 FROM login_throttles`)).toHaveLength(0);
});
