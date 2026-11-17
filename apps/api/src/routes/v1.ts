import type { FastifyPluginCallback } from 'fastify';
import { registerAuthGuard } from '../auth/guard.js';
import { enforceRoutePolicies } from '../auth/permission-policy.js';
import type { AuthServices } from '../auth/services.js';
import { registerAuthRoutes } from './auth.js';
import { registerCsvExportRoutes } from './csv-export.js';
import { registerCsvImportRoutes } from './csv-imports.js';
import { registerHistoryRoutes } from './history.js';
import { registerNoticeRoutes } from './notices.js';
import { registerProjectRoutes } from './projects.js';
import { registerSettingRoutes } from './settings.js';
import { registerTaskRoutes } from './tasks.js';
import { registerSyncRoutes } from './sync.js';
import { registerUserRoutes } from './users.js';
import { registerViewRoutes } from './views.js';

export interface V1Options {
  /** DB を使う部品。渡さなければ（DB なしの試験）ルートを登録しない。 */
  services?: AuthServices;
}

/**
 * /api/v1 配下のルートの入口。認証・認可のガード（回数制限・セッション・状態・CSRF・権限）は、
 * このプラグインの中の全ルートの前に通る（登録した範囲だけ。未登録のパスは 404）。
 * 認証（DES-054）・ユーザー管理（DES-055）・プロジェクト／工程（DES-056）・設定／お知らせ（DES-059）・タスク／ビュー（DES-057・058）・ガント／ダッシュボード・変更履歴・変更確認（DES-058・060・061）・CSV の出力／取り込み（DES-062〜064・066）を登録する。
 * 後続のインクリメントのルートもここに足す。
 */
export const registerV1Routes: FastifyPluginCallback<V1Options> = (app, opts, done) => {
  const services = opts.services;
  if (services !== undefined) {
    // 全ルートの権限の宣言を登録のときに検査する（SEC-072）。ルートの登録より前に置く。
    enforceRoutePolicies(app);
    registerAuthGuard(app, services);
    registerAuthRoutes(app, services);
    registerUserRoutes(app, services);
    registerProjectRoutes(app, services);
    registerSettingRoutes(app, services);
    registerTaskRoutes(app, services);
    registerCsvExportRoutes(app, services);
    registerCsvImportRoutes(app, services);
    registerViewRoutes(app, services);
    registerHistoryRoutes(app, services);
    registerSyncRoutes(app, services);
    registerNoticeRoutes(app, services);
  }
  done();
};
