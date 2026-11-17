/**
 * 取り込みの検査を作業用スレッドで動かす（SEC-097 ⑤。PMO の決定：10 秒で強制的に止める）。
 *  - メインのイベントループを止めない（検査の最中も、ログイン・同期などの API が応答する）。
 *  - 時間（`CSV_LIMITS.parseTimeLimitMs`）を超えたら `terminate()` し、CSV_TIMEOUT を返す。止められない同期処理という前提がない。
 *  - 参照データ（Map・Set）と本文はスレッドへ複製して渡す（5MB と参照データだけ。共有しない）。
 *  - スレッドのメモリにも上限を付ける（超えたら CSV_TIMEOUT と同じ扱い）。
 */
import { Worker } from 'node:worker_threads';
import { CSV_LIMITS } from '@app/shared';
import { csvFileError, type ValidationRefs, type ValidationResult } from './validate.js';
import type { ValidateWorkerInput } from './validate-worker.js';

/** スレッドが使えるメモリ（ヒープ）の上限。5MB の入力に対して十分な余裕を持たせ、暴走だけを止める。 */
const WORKER_MAX_HEAP_MB = 256;

/**
 * ソースのまま動かすとき（開発・試験。`.ts`）は tsx の読み込みを付けて、同じ階層の `.ts` を作業用スレッドにする。
 * 配布物（tsup）では、`validate-worker.js` を `server.js` と同じ場所に出す（tsup.config.ts の entry）。
 */
const FROM_SOURCE = import.meta.url.endsWith('.ts');
const WORKER_URL = new URL(
  FROM_SOURCE ? './validate-worker.ts' : './validate-worker.js',
  import.meta.url,
);

export function validateCsvInWorker(
  bytes: Uint8Array,
  refs: ValidationRefs,
  options: {
    /** 強制的に止めるまでの時間（既定 10 秒）。 */
    timeLimitMs?: number;
    /** スレッドの中の途中判定の時間（既定は `timeLimitMs` と同じ。試験で強制の打ち切りを確かめるときだけ変える）。 */
    innerTimeLimitMs?: number;
  } = {},
): Promise<ValidationResult> {
  const timeLimitMs = options.timeLimitMs ?? CSV_LIMITS.parseTimeLimitMs;
  const input: ValidateWorkerInput = {
    bytes,
    refs,
    timeLimitMs: options.innerTimeLimitMs ?? timeLimitMs,
  };

  return new Promise<ValidationResult>((resolve, reject) => {
    const worker = new Worker(WORKER_URL, {
      workerData: input,
      // 親の環境変数（DB の接続情報・秘密）を検査のスレッドへ渡さない（SEC-104）。
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: WORKER_MAX_HEAP_MB },
      ...(FROM_SOURCE ? { execArgv: ['--import', 'tsx'] } : {}),
    });
    let settled = false;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate(); // 終わったスレッドにも、止まらないスレッドにも同じ（結果を受けた後に残さない）
      settle();
    };
    const timer = setTimeout(() => {
      finish(() => resolve(csvFileError('CSV_TIMEOUT')));
    }, timeLimitMs);

    worker.once('message', (result: ValidationResult) => {
      finish(() => resolve(result));
    });
    worker.once('error', (err: Error & { code?: string }) => {
      // メモリの上限を超えた＝入力が重すぎる。利用者には時間切れと同じ案内にする（行数を減らして分ける）。
      if (err.code === 'ERR_WORKER_OUT_OF_MEMORY') {
        finish(() => resolve(csvFileError('CSV_TIMEOUT')));
        return;
      }
      finish(() => reject(err));
    });
    worker.once('exit', (code) => {
      finish(() => {
        reject(new Error(`CSV の検査のスレッドが結果を返さずに終了しました（code ${code}）`));
      });
    });
  });
}
