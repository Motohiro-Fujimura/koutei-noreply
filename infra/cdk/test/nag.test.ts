import * as cdk from 'aws-cdk-lib';
import { describe, expect, it } from 'vitest';
import { buildEnvConfig, buildOrgConfig, type EnvName } from '../lib/config.js';
import { createEnvironment, createOrganization } from '../lib/environment.js';
import { registerNag, registerOrgNag } from '../lib/nag.js';
import { TEST_CTX } from './helpers.js';

interface Suppressed {
  ruleId: string;
  path: string;
}

/** cdk-nag の検査を付けて合成する。未確認の指摘があれば synth が例外になる。確認済みとして外した指摘を返す。 */
function synthWithNag(envName: EnvName, extra: Record<string, unknown> = {}): Suppressed[] {
  const ctx = { ...TEST_CTX, ...extra };
  const app = new cdk.App({ context: ctx });
  const cfg = buildEnvConfig(envName, ctx);
  const stacks = createEnvironment(app, cfg);
  const plugin = registerNag(app, stacks, cfg.isProd);
  app.synth();
  return plugin.suppressed;
}

function synthOrgWithNag(): Suppressed[] {
  const app = new cdk.App({ context: TEST_CTX });
  const prod = buildEnvConfig('prod', TEST_CTX);
  const stg = buildEnvConfig('stg', TEST_CTX);
  const stacks = createOrganization(app, buildOrgConfig(TEST_CTX), prod, stg);
  const plugin = registerOrgNag(app, stacks);
  app.synth();
  return plugin.suppressed;
}

/** スナップショットの本文：規則 ID と構成パスの組（1行1件、並べ替え済み）。 */
const render = (list: Suppressed[]): string =>
  `${[...new Set(list.map((s) => `${s.ruleId}  ${s.path}`))].sort().join('\n')}\n`;

describe('cdk-nag（AwsSolutions。ADR-006・010）', () => {
  it('prod：未確認の指摘が0件（意図して残す指摘は lib/nag.ts に理由つきで登録してある）。確認済みの構成パスはスナップショットと一致', async () => {
    let suppressed: Suppressed[] = [];
    expect(() => {
      suppressed = synthWithNag('prod');
    }).not.toThrow();
    // 確認済みの規則に、あとから別の資源（ワイルドカードの権限など）が紛れ込むと、ここで差分になる（RV6-005）。
    // 差分が出たら、理由を確かめてから、スナップショットを更新する（pnpm exec vitest run -u）
    await expect(render(suppressed)).toMatchFileSnapshot(
      './__snapshots__/nag-acknowledged-prod.txt',
    );
  });

  it('stg：未確認の指摘が0件。確認済みの構成パスはスナップショットと一致', async () => {
    let suppressed: Suppressed[] = [];
    expect(() => {
      suppressed = synthWithNag('stg');
    }).not.toThrow();
    await expect(render(suppressed)).toMatchFileSnapshot(
      './__snapshots__/nag-acknowledged-stg.txt',
    );
  });

  it('組織（管理・ログアーカイブ）：未確認の指摘が0件（RV6-006）。確認済みの構成パスはスナップショットと一致', async () => {
    let suppressed: Suppressed[] = [];
    expect(() => {
      suppressed = synthOrgWithNag();
    }).not.toThrow();
    await expect(render(suppressed)).toMatchFileSnapshot(
      './__snapshots__/nag-acknowledged-org.txt',
    );
  });

  it('判断待ちの機能をオンにした構成でも未確認の指摘が0件（エンドポイント・DNS Firewall・WAF・NAT 2つ）', () => {
    expect(() =>
      synthWithNag('prod', {
        interfaceEndpoints: 'true',
        dnsFirewall: 'true',
        wafEnabled: 'true',
        natGateways: '2',
      }),
    ).not.toThrow();
  });

  it('検査が実際に働く：新しい指摘（例：暗号化なしの SQS）は synth を失敗させる', () => {
    const app = new cdk.App({ context: TEST_CTX });
    const stacks = createEnvironment(app, buildEnvConfig('stg', TEST_CTX));
    // 確認済みの一覧にない資源を足す
    new cdk.aws_sqs.Queue(stacks.app, 'Unreviewed');
    registerNag(app, stacks, false);
    expect(() => app.synth()).toThrow();
  });

  it('組織のスタックでも検査が働く：確認済みの一覧にない指摘は synth を失敗させる', () => {
    const app = new cdk.App({ context: TEST_CTX });
    const stacks = createOrganization(
      app,
      buildOrgConfig(TEST_CTX),
      buildEnvConfig('prod', TEST_CTX),
      buildEnvConfig('stg', TEST_CTX),
    );
    new cdk.aws_sqs.Queue(stacks.organization, 'Unreviewed');
    registerOrgNag(app, stacks);
    expect(() => app.synth()).toThrow();
  });
});
