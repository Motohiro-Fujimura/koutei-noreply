/**
 * 運用 CLI の入口（ECS の一時タスク `ops`。ADR-010）。
 *   node dist/ops.js <コマンド> …    コマンドは commands.ts を参照
 *
 * 接続先は OPS_DATABASE_URL（host・port・db・ユーザーを含み、パスワードは含めない）。ユーザーは、
 * redact-history・replace-name・reset-mfa は app_ops、bootstrap-admin は app_bootstrap（RV7-013 (a)）。
 * パスワードは IAM データベース認証のトークン。環境変数 PGPASSWORD があればそれを使うが、ECS Exec の記録に残るため
 * 手順書では使わない。なければ、画面に出さずに 1 回入力させる（SEC-108 ②）。
 * このタスクはシークレットを注入されない。登録コードの HMAC の鍵も渡さない（SEC-107。SHA-256 方式で保存する）。
 */
import pg from 'pg';
import { createPasswordHasher } from '../auth/password-hasher.js';
import { createPasswordPolicy } from '../auth/password-policy.js';
import { loadCommonPasswords } from '../auth/common-passwords.js';
import { MultiLineInputError, readHiddenLine } from './read-hidden.js';
import { OPS_USAGE, runOpsCommand, UsageError } from './commands.js';

async function readHidden(prompt: string): Promise<string> {
  try {
    return await readHiddenLine(prompt, process.stdin, process.stdout);
  } catch (err) {
    // 複数行の貼り付けは使い方の誤り（終了コード 2）。
    if (err instanceof MultiLineInputError) throw new UsageError(err.message);
    throw err;
  }
}

/** IAM データベース認証のトークンを、PGPASSWORD がなければ画面に出さずに読む。なければ null。 */
async function resolvePassword(): Promise<string | null> {
  const fromEnv = process.env['PGPASSWORD'];
  if (fromEnv !== undefined && fromEnv !== '') return null; // pg が PGPASSWORD を読む
  const token = (await readHidden('IAM 認証トークン（画面には表示されません）：')).trim();
  return token;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const url = process.env['OPS_DATABASE_URL'] ?? '';
  if (argv.length === 0 || !/^postgres(ql)?:\/\//.test(url)) {
    process.stderr.write(
      `${OPS_USAGE}\n環境変数 OPS_DATABASE_URL（postgresql://app_ops@ホスト:5432/DB 名。bootstrap-admin は app_bootstrap。パスワードは含めない）が必要です\n`,
    );
    return 2;
  }
  let dbToken: string | null;
  try {
    dbToken = await resolvePassword();
  } catch (err) {
    // 端末でない場合など。入力の値は含まない固定の文。
    process.stderr.write(`${err instanceof Error ? err.message : '入力できません'}\n`);
    return 2;
  }
  if (dbToken === '') {
    process.stderr.write('トークンが入力されていません\n');
    return 2;
  }
  const client = new pg.Client(
    dbToken === null ? { connectionString: url } : { connectionString: url, password: dbToken },
  );
  // 切断でプロセスが落ちないように（値は出さない）。
  client.on('error', () => undefined);
  try {
    await client.connect();
    return await runOpsCommand(argv, {
      query: (sql, params) => client.query(sql, params),
      out: (text) => process.stdout.write(text),
      readSecret: readHidden,
      hashPassword: (pw) => createPasswordHasher().hash(pw),
      passwordErrors: async (password, loginId) => {
        // 漏えい照会（外部への通信）は使わず、形・よく使われる一覧だけで検査する。ops のタスクは最小の構成にしたいため。
        // 初期パスワードは利用者が初回のログインで必ず変更し、そのときアプリが漏えい照会をかける（ADR-003）。
        const policy = createPasswordPolicy({
          commonPasswords: loadCommonPasswords(process.env['COMMON_PASSWORDS_FILE']),
          pwned: () => Promise.resolve(false),
        });
        const errors = await policy.check({ field: 'password', password, loginId });
        return errors.map((e) => e.code);
      },
    });
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    // 接続の失敗など。接続文字列（パスワードを含みうる）は出さず、種類だけ示す。
    process.stderr.write(
      `接続または実行に失敗しました：${err instanceof Error ? err.name : 'error'}\n`,
    );
    process.exit(1);
  },
);
