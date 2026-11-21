/**
 * zod の JIT（Function での高速化）を使わない設定。画面は CSP（script-src に 'unsafe-eval' なし）で eval を禁じており、
 * zod は起動時に Function('') を試すため CSP 違反が1件記録される（動作には影響しない）。それを避ける（SEC-092 ②）。
 * index.ts の先頭で読み込む（スキーマの最初の解析より前に設定が効けばよい）。
 */
import { z } from 'zod';

z.config({ jitless: true });
