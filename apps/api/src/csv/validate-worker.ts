/**
 * 取り込みの検査を動かす作業用スレッドの入口（SEC-097 ⑤）。メインのスレッドは `validate-in-worker.ts`。
 * 検査は CPU を使う同期処理なので、メインのスレッド（全利用者の API を動かすイベントループ）で動かさない。
 * 時間を超えたら、メイン側が `terminate()` で強制的に止める。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { validateCsv, type ValidationRefs, type ValidationResult } from './validate.js';

export interface ValidateWorkerInput {
  bytes: Uint8Array;
  refs: ValidationRefs;
  /** スレッドの中でも、途中の時間の判定に使う（強制の打ち切りの前に、自分で止まれるように）。 */
  timeLimitMs: number;
}

const input = workerData as ValidateWorkerInput;
const result: ValidationResult = validateCsv(input.bytes, input.refs, {
  timeLimitMs: input.timeLimitMs,
});
parentPort?.postMessage(result);
