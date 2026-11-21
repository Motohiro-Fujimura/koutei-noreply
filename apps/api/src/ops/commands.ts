/**
 * 運用担当者の CLI のコマンド（ECS の一時タスク `ops` で、ECS Exec から実行する。ADR-010）。
 * 接続は app_ops（IAM データベース認証）。DB の専用関数を呼ぶだけで、表を直接は更新しない（SEC-009）。
 *
 *   redact-history --id <履歴の行 ID> --reason <理由>                      変更履歴の値を伏せ字にする（SEC-093 ②）
 *   replace-name   --user <ID> --reason <理由> [--execute]                  メモの「移行元の担当者」の名前を匿名化名にする（B-101）。
 *                                                                        元の名前は引数に渡さず、画面に出さない入力で 1 行ずつ読む（SEC-108 ①）
 *   reset-mfa      --user <管理者の ID> --reason <理由>                    第二要素の初期化の最終手段（SEC-025）
 *   bootstrap-admin --login-id <ID> --display-name <表示名>                最初の管理者の作成。**接続のユーザーは app_bootstrap**
 *                                                                        （OPS_DATABASE_URL のユーザーを app_bootstrap にする。他の 3 コマンドは app_ops）。パスワードは対話入力
 *
 * 方針：
 *  - 伏せたい文字列そのものは引数に渡さない（redact-history は行 ID だけ。replace-name の名前は画面に出さない入力）。
 *    ECS Exec の記録に、消したい名前・パスワード・トークンを残さないため（SEC-028・108）。
 *  - replace-name は確認の実行（件数だけ）が既定。置換は --execute を付けたときだけ。
 *  - reset-mfa・bootstrap-admin の登録コードは 130 ビットの乱数で作り、鍵を使わない SHA-256（方式の印つき）だけを DB に渡す。
 *    HMAC の鍵（ENROLL_CODE_HMAC_KEY）は ops に渡さない（SEC-107）。平文は標準出力に1度だけ表示する（ログ・監査ログに出さない）。
 *    アプリは保存値の形で HMAC 方式と SHA-256 方式を見分けて照合する（auth/enroll-code.ts）。
 *  - DB が返すエラーの文は、運用担当者に分かる日本語（関数の RAISE EXCEPTION）。そのまま表示する。
 */
import { generateStrongEnrollmentCode, hashEnrollmentCodeSha256 } from '../auth/enroll-code.js';
import { displayNameSchema, LOGIN_ID_PATTERN } from '@app/shared';

export interface OpsDeps {
  query: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  /** 標準出力への書き出し。 */
  out: (text: string) => void;
  /** 画面に出さずに1行読む（パスワード・replace-name の元の名前。引数・環境変数・シェルの履歴に残さない）。 */
  readSecret?: (prompt: string) => Promise<string>;
  /** bootstrap-admin 用：Argon2id のハッシュを作る。 */
  hashPassword?: (password: string) => Promise<string>;
  /** bootstrap-admin 用：パスワードの規則の違反（コード）を返す。なければ空。 */
  passwordErrors?: (password: string, loginId: string) => Promise<string[]>;
}

export class UsageError extends Error {}

interface ParsedArgs {
  flags: Map<string, string[]>;
  switches: Set<string>;
}

const VALUE_FLAGS = new Set(['--id', '--user', '--reason', '--login-id', '--display-name']);
const SWITCHES = new Set(['--execute']);

export function parseOpsArgs(args: readonly string[]): ParsedArgs {
  const flags = new Map<string, string[]>();
  const switches = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (SWITCHES.has(a)) {
      switches.add(a);
    } else if (VALUE_FLAGS.has(a)) {
      const v = args[i + 1];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} の値がありません`);
      flags.set(a, [...(flags.get(a) ?? []), v]);
      i += 1;
    } else {
      throw new UsageError(`知らない引数です：${a}`);
    }
  }
  return { flags, switches };
}

function one(p: ParsedArgs, flag: string): string {
  const v = p.flags.get(flag);
  if (v === undefined || v.length === 0) throw new UsageError(`${flag} が必要です`);
  if (v.length > 1) throw new UsageError(`${flag} は1つだけ指定してください`);
  return v[0] as string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidArg(p: ParsedArgs, flag: string): string {
  const v = one(p, flag);
  if (!UUID.test(v)) throw new UsageError(`${flag} は UUID で指定してください`);
  return v.toLowerCase();
}

export const OPS_USAGE = [
  '使い方：',
  '  ops redact-history --id <履歴の行 ID> --reason <理由>',
  '  ops replace-name --user <利用者 ID> --reason <理由> [--execute]   （元の名前は、画面に出さない入力で 1 行ずつ。空行で終わり）',
  '  ops reset-mfa --user <管理者の利用者 ID> --reason <理由>',
  '  ops bootstrap-admin --login-id <ログイン ID> --display-name <表示名>   （接続のユーザーは app_bootstrap）',
].join('\n');

/** 終了コードを返す（0：成功、1：DB が拒否した・失敗、2：使い方の誤り）。 */
export async function runOpsCommand(argv: readonly string[], deps: OpsDeps): Promise<number> {
  const [command, ...rest] = argv;
  try {
    const p = parseOpsArgs(rest);
    switch (command) {
      case 'redact-history':
        return await redactHistory(p, deps);
      case 'replace-name':
        return await replaceName(p, deps);
      case 'reset-mfa':
        return await resetMfa(p, deps);
      case 'bootstrap-admin':
        return await bootstrapAdmin(p, deps);
      default:
        throw new UsageError(`知らないコマンドです：${command ?? '(なし)'}`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      deps.out(`${err.message}\n${OPS_USAGE}\n`);
      return 2;
    }
    // DB の関数が拒否したときのメッセージ（理由の不足・対象なし・条件を満たさないなど）をそのまま示す。
    const message = err instanceof Error ? err.message : 'エラー';
    deps.out(`失敗しました：${message}\n`);
    return 1;
  }
}

async function redactHistory(p: ParsedArgs, deps: OpsDeps): Promise<number> {
  const raw = one(p, '--id');
  if (!/^[1-9][0-9]{0,18}$/.test(raw)) throw new UsageError('--id は正の整数で指定してください');
  const reason = one(p, '--reason');
  await deps.query('SELECT ops_redact_history_value($1::bigint, $2)', [raw, reason]);
  deps.out(`変更履歴（行 ID ${raw}）の値を伏せ字にしました。監査ログに記録しました。\n`);
  return 0;
}

async function replaceName(p: ParsedArgs, deps: OpsDeps): Promise<number> {
  const user = uuidArg(p, '--user');
  const reason = one(p, '--reason');
  const execute = p.switches.has('--execute');
  // 名前は引数に渡さず、画面に出さずに1行ずつ読む（ECS Exec の記録に残さない。SEC-108 ①）。
  const names = await readNames(deps);
  const r = await deps.query(
    'SELECT ops_replace_name_in_memos($1::uuid, $2::text[], $3, $4) AS n',
    [user, names, reason, !execute],
  );
  const n = Number(r.rows[0]?.['n'] ?? 0);
  deps.out(
    execute
      ? `${n} 行（タスクのメモと変更履歴）の名前を置き換えました。監査ログに記録しました。\n`
      : `確認の実行です。置き換わる行は ${n} 行です（何も変えていません）。置き換えるときは --execute を付けてください。\n`,
  );
  return 0;
}

const MAX_NAMES = 20;
const MAX_NAME_LENGTH = 100;

/** 元の名前を、空行までの1行ずつで読む（画面に出さない）。DB の関数と同じ 1〜20 件・各 1〜100 文字。 */
async function readNames(deps: OpsDeps): Promise<string[]> {
  if (deps.readSecret === undefined) {
    throw new UsageError('この環境では元の名前の対話入力を使えません（端末から実行してください）');
  }
  const names: string[] = [];
  for (;;) {
    const line = (
      await deps.readSecret(
        `元の名前（${names.length + 1} 件目。画面には表示されません。入力を終えるときは空行）：`,
      )
    ).trim();
    if (line === '') break;
    if ([...line].length > MAX_NAME_LENGTH) {
      throw new UsageError(`元の名前は 1〜${MAX_NAME_LENGTH} 文字にしてください`);
    }
    names.push(line);
    if (names.length > MAX_NAMES) throw new UsageError(`元の名前は ${MAX_NAMES} 件までです`);
  }
  if (names.length === 0) throw new UsageError('元の名前が入力されていません');
  return names;
}

async function resetMfa(p: ParsedArgs, deps: OpsDeps): Promise<number> {
  const user = uuidArg(p, '--user');
  const reason = one(p, '--reason');
  const code = generateStrongEnrollmentCode();
  await deps.query('SELECT ops_reset_mfa($1::uuid, $2, $3::bytea)', [
    user,
    reason,
    hashEnrollmentCodeSha256(code),
  ]);
  // 登録コードは、この1回だけ表示する（再表示はできない。ログ・監査ログには残さない）。
  deps.out(
    `第二要素を初期化しました。登録コード（24時間有効・1回限り。この画面を閉じると再表示できません）：${code}\n`,
  );
  return 0;
}

/**
 * 最初の管理者の作成（ADR-003・ADR-010）。有効な管理者が1人もいないときだけ DB の関数が動く（SEC-042）。
 * パスワードは対話で2回入力させ（画面に出さない。引数・環境変数・ログに残さない）、規則を検査して Argon2id のハッシュだけを渡す。
 * 初期パスワードは72時間、登録コードは24時間で失効する。登録コードは標準出力に1度だけ表示する。
 */
async function bootstrapAdmin(p: ParsedArgs, deps: OpsDeps): Promise<number> {
  const loginId = one(p, '--login-id');
  const displayNameInput = one(p, '--display-name');
  if (!LOGIN_ID_PATTERN.test(loginId)) {
    throw new UsageError(
      '--login-id は半角の小文字・数字・. _ @ - の3〜64文字で、先頭は英数字にしてください',
    );
  }
  // 画面と同じ規則で検査する（制御文字・方向制御文字などの偽装用の文字、予約の接頭辞、長さ。RV7-006）。
  const parsedName = displayNameSchema.safeParse(displayNameInput);
  if (!parsedName.success) {
    throw new UsageError(
      '--display-name は表示名の規則（1〜50 文字、使えない文字・予約の接頭辞なし）に合いません',
    );
  }
  const displayName = parsedName.data;
  const { readSecret, hashPassword, passwordErrors } = deps;
  if (readSecret === undefined || hashPassword === undefined || passwordErrors === undefined) {
    throw new UsageError('この環境ではパスワードの対話入力を使えません');
  }
  const password = await readSecret('初期パスワード：');
  const again = await readSecret('もう一度入力：');
  if (password !== again) {
    deps.out('入力が一致しません。作成していません。\n');
    return 2;
  }
  const errors = await passwordErrors(password, loginId);
  if (errors.length > 0) {
    deps.out(`パスワードが規則に合いません（${errors.join('、')}）。作成していません。\n`);
    return 2;
  }
  const code = generateStrongEnrollmentCode();
  await deps.query('SELECT ops_create_first_admin($1, $2, $3, $4::bytea) AS id', [
    loginId,
    displayName,
    await hashPassword(password),
    hashEnrollmentCodeSha256(code),
  ]);
  deps.out(
    `最初の管理者を作成しました。初期パスワードは72時間以内に変更してください。登録コード（24時間有効・1回限り。再表示できません）：${code}\n`,
  );
  return 0;
}
