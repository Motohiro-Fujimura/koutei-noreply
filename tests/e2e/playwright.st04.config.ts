/**
 * ST-04 専用の設定：playwright.config.ts と同じで、API の標準出力を通し（stdout: 'pipe'）、ログの水準を debug にする。
 * 標準出力は、実行したシェルの出力をファイルにリダイレクトして採取する（行頭に [WebServer] が付く）。
 *  - st04 の spec は、この設定が立てる印（E2E_DEDICATED=st04）と ST04_VALUES_FILE の両方があるときだけ動く（RVF-066）。
 *  - 秘密の値が残らないよう、trace・screenshot・video は切る（RVF-068）。
 */
import base from './playwright.config.js';

process.env['E2E_DEDICATED'] = 'st04';

const servers = base.webServer;
if (!Array.isArray(servers) || servers.length < 2)
  throw new Error('webServer の構成が想定と違います');
const [api, web] = servers;
if (api === undefined || web === undefined) throw new Error('webServer の構成が想定と違います');

export default {
  ...base,
  testIgnore: [],
  testMatch: 'st04-log-secrets.spec.ts',
  reporter: [['list']],
  use: { ...base.use, trace: 'off' as const, screenshot: 'off' as const, video: 'off' as const },
  webServer: [{ ...api, stdout: 'pipe' as const, env: { ...api.env, LOG_LEVEL: 'debug' } }, web],
};
