/**
 * TOTP（RFC 6238。SHA-1・30秒・6桁）のコード計算。API の仕様（apps/api/src/auth/totp.ts）と同じ。
 * 製品コードを import しない（Playwright の変換と衝突を避けるため）ので、ここに小さく持つ。
 *
 * 注意：API は一度受理した区間（30秒）のコードを再利用できない（RV1 の再利用拒否）。同じ利用者で続けてログインするときは、
 * `nextTotpCode` が次の区間まで待つ。
 */
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { E2E_DIR } from './env.js';

const PERIOD_SECONDS = 30;
const DIGITS = 6;

export function stepAt(nowMs: number): number {
  return Math.floor(nowMs / 1000 / PERIOD_SECONDS);
}

export function totpCodeForStep(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    (((mac[offset + 1] ?? 0) & 0xff) << 16) |
    (((mac[offset + 2] ?? 0) & 0xff) << 8) |
    ((mac[offset + 3] ?? 0) & 0xff);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * 利用者（ログイン ID）ごとに、最後に使った区間。ワーカーが作り直されても同じ区間を再利用して失敗が連鎖しないよう、
 * tests/e2e/.state/totp-steps.json（git 管理外）にも書く（RVT7-009）。
 */
const STEPS_FILE = resolve(E2E_DIR, '.state', 'totp-steps.json');
const lastUsedStep = new Map<string, number>(loadSteps());

function loadSteps(): [string, number][] {
  try {
    if (!existsSync(STEPS_FILE)) return [];
    return Object.entries(JSON.parse(readFileSync(STEPS_FILE, 'utf8')) as Record<string, number>);
  } catch {
    return [];
  }
}

function saveSteps(): void {
  mkdirSync(dirname(STEPS_FILE), { recursive: true });
  writeFileSync(STEPS_FILE, JSON.stringify(Object.fromEntries(lastUsedStep)), 'utf8');
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * 未使用の区間のコードを返す。直前に使った区間と同じなら、次の区間になるまで待つ（最大 30 秒）。
 * 別プロセス（別のワーカー）が同じ利用者で同時にログインすると衝突するため、E2E は workers=1 で動かす。
 */
export async function nextTotpCode(loginId: string, secret: Buffer): Promise<string> {
  for (;;) {
    const step = stepAt(Date.now());
    const last = lastUsedStep.get(loginId);
    if (last === undefined || step > last) {
      lastUsedStep.set(loginId, step);
      saveSteps();
      return totpCodeForStep(secret, step);
    }
    // 区間の切り替わり＋少しの余裕（ブラウザとサーバーの時計のずれ）まで待つ
    await sleep((step + 1) * PERIOD_SECONDS * 1000 - Date.now() + 300);
  }
}

/** 画面に出るセットアップキー（Base32。4文字ごとの空白つき）を秘密のバイト列にする。 */
export function decodeBase32(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.replace(/[\s=-]/g, '').toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) throw new Error(`Base32 ではない文字があります：${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
