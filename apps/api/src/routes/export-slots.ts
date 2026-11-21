/**
 * CSV 出力の同時本数の枠（SEC-098 ①②・SEC-114）。
 *  - 同じ利用者は同時に 1 本、タスク（プロセス）全体では maxConcurrent 本まで。超えたら 429 RATE_LIMITED。
 *  - 本文は全部作ってから 1 回で返すため、作り終えたあとの「送信」の間もメモリ（約 330MB/本）を持ち続ける。
 *    受信を遅くして枠を占める使い方を防ぐため、枠は本文の作成の完了ではなく、**送信の完了・接続の切断**（応答の `close`）で空ける。
 *  - 送信が sendTimeoutMs を超えたら、接続を切って枠を空ける（遅い受信で占められ続けないように）。
 */
import type { EventEmitter } from 'node:events';
import { AppError } from '../http/app-error.js';

/** 応答の送信の上限（ミリ秒）。20,000 件の CSV（数 MB〜数十 MB）を、遅い回線でも送り終えられる長さ。stg で見直す。 */
export const EXPORT_SEND_TIMEOUT_MS = 120_000;

/** 応答の下位の形（node の ServerResponse の一部）。 */
export interface ResponseLike extends Pick<EventEmitter, 'once'> {
  destroyed: boolean;
  writableFinished: boolean;
  destroy(error?: Error): unknown;
}

export interface ExportSlot {
  /** 枠を空ける（何度呼んでもよい）。 */
  release(): void;
  /** 応答を送り始めたあと、送信の完了・切断・時間切れで枠を空けるよう、応答につなぐ。 */
  holdUntilSent(raw: ResponseLike): void;
}

export interface ExportSlots {
  /** 枠を取る。取れなければ 429 RATE_LIMITED。 */
  acquire(userId: string): ExportSlot;
  /** 使用中の本数（試験用）。 */
  readonly size: number;
}

export function createExportSlots(options: {
  maxConcurrent: () => number;
  sendTimeoutMs?: number;
}): ExportSlots {
  const sendTimeoutMs = options.sendTimeoutMs ?? EXPORT_SEND_TIMEOUT_MS;
  const active = new Set<string>();
  return {
    get size() {
      return active.size;
    },
    acquire(userId) {
      if (active.has(userId) || active.size >= options.maxConcurrent()) {
        throw new AppError('RATE_LIMITED', { retryAfterSeconds: 1 });
      }
      active.add(userId);
      let released = false;
      let timer: NodeJS.Timeout | undefined;
      const release = (): void => {
        if (released) return;
        released = true;
        if (timer !== undefined) clearTimeout(timer);
        active.delete(userId);
      };
      return {
        release,
        holdUntilSent(raw) {
          // すでに送り終えた・切れている場合は、すぐ空ける。
          if (raw.writableFinished || raw.destroyed) {
            release();
            return;
          }
          raw.once('close', release); // 送信の完了でも、途中の切断でも、最後に発生する。
          timer = setTimeout(() => {
            raw.destroy();
            release();
          }, sendTimeoutMs);
          timer.unref();
        },
      };
    },
  };
}
