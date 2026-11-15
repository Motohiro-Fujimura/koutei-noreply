/**
 * ログイン試行の制限（login_throttles。データ編 2.2.3、NFR-008、REQ-001、SEC-005）。
 *  - キーはログイン ID（小文字・NFKC）の HMAC-SHA256（16進）。存在しない ID も同じ扱い。生の文字列は保存しない。
 *  - パスワード・第二要素・登録コードのどの誤りも同じ行に数える。5回目の失敗で15分ロック。
 *  - ロック中は加算しない（ロックの延長による締め出しを避ける）。成功時は行を削除（ロック中は成功しても拒否）。
 *  - 試行は照合の「前」に1文の UPSERT で確保する（reserveAttempt。SEC-053）。確認と記録の間に照合を挟むと、
 *    同時に送られた要求が全部ロックの確認を通ってしまう（TOCTOU）。確保した試行は、失敗なら確定（recordFailure）、
 *    成功・数えない失敗なら返す（refundAttempt）か行を消す（clearThrottle）。failed_count は「失敗＋照合中の試行」。
 *  - 照合中の試行がすでに上限の数あるときの次の確保は、ロックして断る（同時の一斉送信を、ロックの確定を待たずに止める）。
 */
import { LOGIN_LOCK } from '@app/shared';
import { hmacSha256 } from './crypto.js';
import type { Db } from './sessions.js';

/** ログイン ID の正規化：前後の空白を除き、NFKC・小文字（データ編 2.2.3）。 */
export function normalizeLoginId(loginId: string): string {
  return loginId.trim().normalize('NFKC').toLowerCase();
}

export function loginKeyOf(hmacKey: Buffer, loginId: string): string {
  return hmacSha256(hmacKey, normalizeLoginId(loginId)).toString('hex');
}

export interface ThrottleStatus {
  locked: boolean;
  /** ロック中の残り秒数（ロックでなければ 0）。 */
  retryAfterSeconds: number;
}

const NOT_LOCKED: ThrottleStatus = { locked: false, retryAfterSeconds: 0 };

interface Row {
  locked: boolean;
  retry_after: number;
}

/**
 * 残り秒数は四捨五入（列は timestamptz(3) で、now() + 15分 が切り上げられて 900.0005 秒になり、切り上げだと 901 になるため）。
 */
function toStatus(row: Row | undefined): ThrottleStatus {
  if (row === undefined || !row.locked) return NOT_LOCKED;
  return { locked: true, retryAfterSeconds: Math.max(1, row.retry_after) };
}

export async function getThrottle(db: Db, key: string): Promise<ThrottleStatus> {
  const rows = await db.$queryRaw<Row[]>`
    SELECT true AS locked,
           ROUND(EXTRACT(EPOCH FROM (locked_until - now())))::int AS retry_after
    FROM login_throttles
    WHERE login_key = ${key} AND locked_until > now()`;
  return toStatus(rows[0]);
}

/**
 * 試行を1回確保する（照合の前に呼ぶ。SEC-053）。locked: false なら確保できた（照合してよい）。
 * 1文の UPSERT なので、同時の要求も1件ずつ順に数えられ、上限（5）を超えた確保は照合に進めない。
 *  - ロック中：何も変えず、断る。
 *  - 失敗＋照合中がすでに5：このときロックして断る（5件の照合の結果を待たない）。
 *  - それ以外：1つ増やして確保。ロック期限が過ぎた行は locked_until を NULL に戻す。
 */
export async function reserveAttempt(db: Db, key: string): Promise<ThrottleStatus> {
  const rows = await db.$queryRaw<Row[]>`
    INSERT INTO login_throttles (login_key, failed_count, locked_until, last_failed_at, updated_at)
    VALUES (${key}, 1, NULL, now(), now())
    ON CONFLICT (login_key) DO UPDATE SET
      failed_count = CASE
        WHEN login_throttles.locked_until > now() THEN login_throttles.failed_count
        WHEN login_throttles.failed_count >= ${LOGIN_LOCK.maxFailures} THEN 0
        ELSE login_throttles.failed_count + 1 END,
      locked_until = CASE
        WHEN login_throttles.locked_until > now() THEN login_throttles.locked_until
        WHEN login_throttles.failed_count >= ${LOGIN_LOCK.maxFailures}
          THEN now() + make_interval(secs => ${LOGIN_LOCK.lockSeconds})
        ELSE NULL END,
      last_failed_at = CASE
        WHEN login_throttles.locked_until > now() THEN login_throttles.last_failed_at
        ELSE now() END,
      updated_at = now()
    RETURNING (locked_until > now()) AS locked,
              ROUND(EXTRACT(EPOCH FROM (locked_until - now())))::int AS retry_after`;
  return toStatus(rows[0]);
}

/**
 * 確保した試行が失敗だったとき（数えるのは確保のときに済んでいる）。失敗＋照合中が上限に達していればロックする。
 * すでにロック中（別の確保がロックした）なら、そのロックの状態を返す。
 */
export async function recordFailure(db: Db, key: string): Promise<ThrottleStatus> {
  const rows = await db.$queryRaw<Row[]>`
    UPDATE login_throttles SET
      failed_count = 0,
      locked_until = now() + make_interval(secs => ${LOGIN_LOCK.lockSeconds}),
      updated_at = now()
    WHERE login_key = ${key}
      AND (locked_until IS NULL OR locked_until <= now())
      AND failed_count >= ${LOGIN_LOCK.maxFailures}
    RETURNING true AS locked,
              ROUND(EXTRACT(EPOCH FROM (locked_until - now())))::int AS retry_after`;
  return rows[0] === undefined ? getThrottle(db, key) : toStatus(rows[0]);
}

/**
 * 確保した試行を1つ返す（失敗に数えない結果のとき：成功した管理者のパスワード照合、期限切れの登録コード、
 * 規則違反の新パスワードなど）。0になったら行を消す。ロック中は触れない（ロックは15分続く）。
 */
export async function refundAttempt(db: Db, key: string): Promise<void> {
  const deleted = await db.$executeRaw`
    DELETE FROM login_throttles
    WHERE login_key = ${key} AND failed_count <= 1 AND (locked_until IS NULL OR locked_until <= now())`;
  if (deleted > 0) return;
  await db.$executeRaw`
    UPDATE login_throttles SET failed_count = GREATEST(failed_count - 1, 0), updated_at = now()
    WHERE login_key = ${key} AND (locked_until IS NULL OR locked_until <= now())`;
}

/**
 * 成功のトランザクションの最初に、ロックを確かめ直して行を押さえる（SEC-053）。行を FOR UPDATE で押さえるので、
 * 確かめた後・成功の処理の間に、別の要求がロックすることはない（確保の UPSERT は、このトランザクションの終わりまで待つ）。
 * ロック中なら、その要求は成功にしない。
 */
export async function lockedForSuccess(tx: Db, key: string): Promise<ThrottleStatus> {
  const rows = await tx.$queryRaw<Row[]>`
    SELECT (locked_until IS NOT NULL AND locked_until > now()) AS locked,
           ROUND(EXTRACT(EPOCH FROM (locked_until - now())))::int AS retry_after
    FROM login_throttles
    WHERE login_key = ${key}
    FOR UPDATE`;
  return toStatus(rows[0]);
}

/**
 * 行を消す。成功したとき（ロック中は呼ばない：呼び出し側が先にロックを確かめる）と、管理者によるパスワード再設定の
 * とき（ロック解除。データ編 2.2.3）に使う。
 */
export async function clearThrottle(db: Db, key: string): Promise<void> {
  await db.$executeRaw`DELETE FROM login_throttles WHERE login_key = ${key}`;
}
