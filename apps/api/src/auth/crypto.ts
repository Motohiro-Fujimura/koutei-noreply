/**
 * 認証まわりの暗号の部品（ADR-003、データ編 2.2.1〜2.2.3）。
 * 鍵は呼び出し側が設定（環境変数＝Secrets Manager）から渡す。このファイルは鍵を持たず、値をログに出さない。
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** Prisma の Bytes 列に渡せる形（Buffer は ArrayBufferLike のため型が合わない）。 */
export type Bytes = Uint8Array<ArrayBuffer>;

export function asBytes(data: Uint8Array): Bytes {
  return Uint8Array.from(data);
}

export function sha256(data: string | Uint8Array): Bytes {
  return asBytes(createHash('sha256').update(data).digest());
}

export function hmacSha256(key: Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/** 乱数のトークン（base64url）。セッション ID・CSRF トークンに使う。 */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * 定数時間の比較（SEC-014）。長さが違っても時間が変わらないよう、ダイジェスト同士を比べる。
 * 秘密の値の比較（CSRF トークン・登録コードの HMAC）に使う。
 */
export function safeEqual(a: string | Buffer, b: string | Buffer): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

// ---- base32（RFC 4648。TOTP の秘密の表記。パディングなし） ----

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32.charAt((value << (5 - bits)) & 31);
  return out;
}

// ---- TOTP の秘密の暗号化（AES-256-GCM。データ編 2.2.1） ----

/** `[形式1][鍵ID1][nonce12][暗号文][タグ16]`。形式 1 は GCM・nonce 12・タグ 16。 */
const FORMAT_VERSION = 1;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = 2;

export interface TotpKeyring {
  /** 鍵 ID → 鍵（32 バイト）。 */
  keys: ReadonlyMap<number, Buffer>;
  /** 新しく暗号化するときに使う鍵 ID。 */
  currentKeyId: number;
}

/** AAD は利用者 ID。別の利用者の行へ暗号文を移し替えても復号できないようにする。 */
export function encryptTotpSecret(secret: Buffer, userId: string, ring: TotpKeyring): Buffer {
  const key = ring.keys.get(ring.currentKeyId);
  if (key === undefined) throw new Error('TOTP の暗号鍵がありません');
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LENGTH });
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const body = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([
    Buffer.from([FORMAT_VERSION, ring.currentKeyId]),
    nonce,
    body,
    cipher.getAuthTag(),
  ]);
}

/** 復号に失敗したら例外（改ざん・鍵違い・利用者違い）。メッセージに値を含めない。 */
export function decryptTotpSecret(blob: Buffer, userId: string, ring: TotpKeyring): Buffer {
  if (blob.length < HEADER_LENGTH + NONCE_LENGTH + TAG_LENGTH + 1 || blob[0] !== FORMAT_VERSION) {
    throw new Error('TOTP の秘密の形式が正しくありません');
  }
  const key = ring.keys.get(blob[1] ?? 0);
  if (key === undefined) throw new Error('TOTP の暗号鍵がありません');
  const nonce = blob.subarray(HEADER_LENGTH, HEADER_LENGTH + NONCE_LENGTH);
  const tag = blob.subarray(blob.length - TAG_LENGTH);
  const body = blob.subarray(HEADER_LENGTH + NONCE_LENGTH, blob.length - TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LENGTH });
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

/** 現在の鍵 ID と違う鍵 ID で暗号化された秘密か（成功した確認のときに暗号化し直す。SEC-060）。 */
export function needsReencrypt(blob: Buffer, currentKeyId: number): boolean {
  return blob.length > 1 && blob[1] !== currentKeyId;
}
