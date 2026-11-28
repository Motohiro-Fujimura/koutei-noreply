import type { Plugin } from 'vite';
import { devUrlPath, staticTextMiddleware } from './dev-static-text.js';
import { renderPurposeFile } from './src/messages/purpose.js';

export const PURPOSE_FILE_NAME = 'purpose.txt';

/**
 * 「このシステムの利用目的」を `dist/purpose.txt` に出す（設計 5.1.1・7.1.2。RV7-025）。
 * `third-party-notices.txt` と同じく、ビルドで出す静的な資源（ログインなしで読める。API が dist の一覧から配る）。
 * 文面は `src/messages/purpose.ts` の定数 1 か所から作る（画面内の文と同じ出所）。
 * 開発サーバーでも同じ URL で読めるよう、`configureServer` で同じ本文・ヘッダーを返す（RVF-002）。
 */
export function purposeTxtPlugin(): Plugin {
  return {
    name: 'purpose-txt',
    configureServer(server) {
      server.middlewares.use(
        staticTextMiddleware(devUrlPath(server, PURPOSE_FILE_NAME), renderPurposeFile),
      );
    },
    // ビルドのときだけ動く（開発サーバーでは generateBundle は呼ばれない）
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: PURPOSE_FILE_NAME, source: renderPurposeFile() });
    },
  };
}
