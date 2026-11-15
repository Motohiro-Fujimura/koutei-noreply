import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

export type { Prisma } from '../generated/prisma/client.js';
export { PrismaClient };

/**
 * 実行時のアプリ用の Prisma Client。接続は app_user（DDL 不可・監査ログは追記のみ。DES-049）。
 * Prisma 7 はドライバーアダプター（pg）経由で接続する。
 */
export function createPrismaClient(options: {
  databaseUrl: string;
  poolMax: number;
}): PrismaClient {
  const adapter = new PrismaPg({ connectionString: options.databaseUrl, max: options.poolMax });
  // errorFormat: minimal ＝ エラーのメッセージに、問い合わせの引数（値）を含めない（SEC-041）。
  return new PrismaClient({ adapter, errorFormat: 'minimal' });
}

/** /healthz 用。DB に接続して 1 を返せるかを確かめる。 */
export async function checkDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}
