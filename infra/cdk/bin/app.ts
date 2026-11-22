#!/usr/bin/env node
/**
 * CDK アプリの入口。環境はコンテキストで選ぶ：`-c env=stg|prod|org`。
 * AWS のアカウント ID・ドメイン・証明書・ビルド ID・イメージのダイジェストなどはコンテキスト（または環境変数）で渡す。
 * synth・試験だけ `-c allowPlaceholders=true` で仮の値（111111111111 など）を使える。
 * このアプリは synth で AWS に接続しない（参照・検索を使わない）。
 */
import * as cdk from 'aws-cdk-lib';
import { buildEnvConfig, buildOrgConfig, type Ctx } from '../lib/config.js';
import { createEnvironment, createOrganization } from '../lib/environment.js';
import { registerNag, registerOrgNag } from '../lib/nag.js';

const app = new cdk.App();
const ctx = app.node.getAllContext() as Ctx;

const envCtx = ctx['env'];
const target = typeof envCtx === 'string' ? envCtx : '';
if (target === 'stg' || target === 'prod') {
  const cfg = buildEnvConfig(target, ctx, process.env);
  const stacks = createEnvironment(app, cfg);
  // cdk-nag の検査（ADR-006）。常に有効。意図して残す指摘は lib/nag.ts に理由つきで登録する
  // （-c nag=false で一時的に外せるが、CI では外さない）
  if (String(ctx['nag']) !== 'false') registerNag(app, stacks, cfg.isProd);
} else if (target === 'org') {
  // 組織のスタックは、許可セットの資源の ARN を作るため prod・stg の設定も要る（値は同じコンテキスト）
  // 許可セットの文書に要るのは prefix・アカウント・リージョンだけ。それ以外の値は仮の値でよい（デプロイしない）。
  const shared = { ...ctx, allowPlaceholders: 'true', buildId: 'org-0000000abc' };
  // 本番 DB の DbiResourceId（データ層のデプロイの後。DataStack の出力 DbResourceId）は prodDbResourceId で渡す（SEC-119）
  const prod = buildEnvConfig(
    'prod',
    { ...shared, account: ctx['prodAccount'], dbResourceId: ctx['prodDbResourceId'] },
    {},
  );
  const stg = buildEnvConfig(
    'stg',
    { ...shared, account: ctx['stgAccount'], dbResourceId: ctx['stgDbResourceId'] },
    {},
  );
  const orgStacks = createOrganization(app, buildOrgConfig(ctx), prod, stg);
  // 最も権限の大きい組織のスタックも cdk-nag の検査の対象（RV6-006）
  if (String(ctx['nag']) !== 'false') registerOrgNag(app, orgStacks);
} else {
  throw new Error(
    'コンテキスト env に stg・prod・org のどれかを指定してください（例：-c env=stg）',
  );
}
