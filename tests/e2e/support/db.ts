/**
 * E2E 専用 DB（koutei_e2e）への直接の操作（時刻の操作・状態の巻き戻し・確認）。
 * ルートには pg が無いため、apps/api の依存（pg）を借りる。接続は app_owner（E2E 専用 DB のみ。assertE2eDatabase で確認）。
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { API_DIR, assertE2eDatabase, e2eDatabaseUrls } from './env.js';

interface PgClient {
  connect(): Promise<void>;
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
  end(): Promise<void>;
}
type PgClientCtor = new (config: { connectionString: string }) => PgClient;

const requireFromApi = createRequire(resolve(API_DIR, 'package.json'));
const { Client } = requireFromApi('pg') as { Client: PgClientCtor };

/** 1回の問い合わせ（接続して実行して閉じる。E2E の頻度なら十分）。 */
export async function sql(
  text: string,
  values: unknown[] = [],
): Promise<Record<string, unknown>[]> {
  const { ownerUrl } = e2eDatabaseUrls();
  assertE2eDatabase(ownerUrl);
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    return (await client.query(text, values)).rows;
  } finally {
    await client.end();
  }
}
