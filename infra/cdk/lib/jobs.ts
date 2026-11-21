/**
 * 各ファミリーの起動コマンド（entryPoint・command）。確定した値（RV6-013 (b)・SEC-115）。
 *
 * イメージ（リポジトリ直下の Dockerfile）の `/app/bin/` に、ファミリーごとの固定のスクリプト（`docker/bin/*.sh`）がある。
 * どのスクリプトも、許可した引数・環境変数だけを受け付け、それ以外は何も実行せず終了コード 2 で止まる
 * （ECS の `command`・環境変数の上書きで別の処理をさせない。ADR-010 3. の 3.）。
 * ここを変えるときは、docker/bin のスクリプトと試験（test/entrypoints.test.ts）を同時に直す。
 *
 * - app：引数なし（entryPoint を CDK が固定し、command は空）
 * - migrate：引数は `deploy` だけ（prisma migrate deploy）
 * - smoke：引数は `run` だけ
 * - purge：`purge`・`purge --hourly`・`purge --targets 名前,…`
 * - backup：引数は `backup` だけ
 * - ops・restore：引数なし。何も実行せず待つ（ECS Exec で入る）
 */
export interface JobCommand {
  readonly entryPoint: string[];
  readonly command: string[];
}

const BIN = '/app/bin';

export const JOBS = {
  app: { entryPoint: [`${BIN}/app-entrypoint.sh`], command: [] },
  migrate: { entryPoint: [`${BIN}/migrate-entrypoint.sh`], command: ['deploy'] },
  smoke: { entryPoint: [`${BIN}/smoke-entrypoint.sh`], command: ['run'] },
  ops: { entryPoint: [`${BIN}/ops-entrypoint.sh`], command: [] },
  backup: { entryPoint: [`${BIN}/backup-entrypoint.sh`], command: ['backup'] },
  // 引数なしは履歴・監査ログ・お知らせの保持期間の削除（毎日 02:00。実装メモ B-123）
  purge: { entryPoint: [`${BIN}/purge-entrypoint.sh`], command: ['purge'] },
  restore: { entryPoint: [`${BIN}/restore-entrypoint.sh`], command: [] },
} as const satisfies Record<string, JobCommand>;

/** 毎時の期限切れデータの削除（セッション・取り込みデータ。DES-067）。purge の起動時の上書き。 */
export const PURGE_HOURLY_COMMAND = ['purge', '--hourly'];

/** アプリのコンテナを動かすユーザー（非 root）。Dockerfile の UID/GID（10001）と同じ。 */
export const CONTAINER_USER = '10001:10001';

/** イメージの中の画面（apps/web の dist）の場所。API が配信する（環境変数 WEB_DIST_DIR。RV6-004）。 */
export const WEB_DIST_DIR = '/app/web';

/** イメージの中の RDS の CA の束（Dockerfile が入れる。NODE_EXTRA_CA_CERTS。RV6-010）。 */
export const RDS_CA_BUNDLE = '/etc/ssl/certs/rds-global-bundle.pem';
