import type * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import { AccessStack } from './access-stack.js';
import { AppStack } from './app-stack.js';
import { BackupOsakaStack, BackupStack } from './backup-stack.js';
import { BootstrapPrereqStack } from './bootstrap-prereq-stack.js';
import { names, type EnvConfig, type OrgConfig } from './config.js';
import { DataStack } from './data-stack.js';
import { MonitoringStack } from './monitoring-stack.js';
import { NetworkStack } from './network-stack.js';
import { LogArchiveStack, OrganizationStack } from './organization-stack.js';

export interface EnvironmentStacks {
  prereq: BootstrapPrereqStack;
  network: NetworkStack;
  data: DataStack;
  app: AppStack;
  access: AccessStack;
  monitoring: MonitoringStack;
  backupOsaka: BackupOsakaStack;
  backup: BackupStack;
}

/** 1つの環境（stg か prod）のスタック一式。stg と prod は同じコードをパラメータ違いで作る（ADR-006）。 */
export function createEnvironment(scope: Construct, cfg: EnvConfig): EnvironmentStacks {
  const n = names(cfg);
  const env = { account: cfg.account, region: cfg.region };
  const common = (description: string): cdk.StackProps => ({
    env,
    description: `${description}（${cfg.prefix}）`,
    terminationProtection: cfg.isProd,
    tags: { Project: 'koutei-kanri', Environment: cfg.envName },
  });
  const sn = (suffix: string) => `${cfg.prefix}-${suffix}`;

  // 最初に人が1回だけデプロイする（cdk bootstrap の前。手順は docs/09_release/環境構成.md）
  const prereq = new BootstrapPrereqStack(scope, sn('bootstrap-prereq'), {
    ...common('cdk bootstrap の前提（権限の境界・CloudFormation 実行ロールの権限）'),
    cfg,
  });

  const network = new NetworkStack(scope, sn('network'), { ...common('ネットワーク'), cfg });
  const data = new DataStack(scope, sn('data'), {
    ...common('データ層（RDS・鍵・シークレット）'),
    cfg,
    network,
  });
  const appStackName = sn('app');
  const app = new AppStack(scope, appStackName, {
    ...common('アプリ層（ECR・ECS・ALB・定期処理）'),
    cfg,
    network,
    data,
  });
  const access = new AccessStack(scope, sn('access'), {
    ...common('権限（GitHub OIDC・復元用ロール）'),
    cfg,
    data,
    appStackName,
    restoreTaskDefinitionArn: app.taskDefs.restore.taskDefinitionArn,
  });
  const monitoring = new MonitoringStack(scope, sn('monitoring'), {
    ...common('監視・通知・検知'),
    cfg,
    network,
    data,
    app,
    appStackName,
  });
  const backupOsaka = new BackupOsakaStack(scope, sn('backup-osaka'), {
    env: { account: cfg.account, region: cfg.backupRegion },
    description: `バックアップ（大阪）（${cfg.prefix}）`,
    terminationProtection: cfg.isProd,
    tags: { Project: 'koutei-kanri', Environment: cfg.envName },
    cfg,
  });
  const backup = new BackupStack(scope, sn('backup'), {
    ...common('バックアップ計画（東京→大阪）'),
    cfg,
    db: data.db,
  });

  // デプロイの順序：ロールが先（鍵ポリシー・バケットポリシーが名前でロールを参照するため）
  access.addStackDependency(app);
  monitoring.addStackDependency(app);
  backupOsaka.addStackDependency(app);
  backupOsaka.addStackDependency(access);
  backup.addStackDependency(access);
  backup.addStackDependency(backupOsaka);

  // 作成するロールには権限の境界を必ず付ける（CloudFormation の実行ロールの条件と対。ADR-010 3. の 4.）
  for (const stack of [network, data, app, access, monitoring, backupOsaka, backup]) {
    iam.PermissionsBoundary.of(stack).apply(
      iam.ManagedPolicy.fromManagedPolicyArn(stack, 'PermissionsBoundary', n.boundaryPolicyArn),
    );
  }

  return { prereq, network, data, app, access, monitoring, backupOsaka, backup };
}

/** 組織（管理アカウントとログアーカイブのアカウント）のスタック。 */
export function createOrganization(
  scope: Construct,
  org: OrgConfig,
  prod: EnvConfig,
  stg: EnvConfig,
): { organization: OrganizationStack; logArchive: LogArchiveStack } {
  const logArchive = new LogArchiveStack(scope, 'koutei-org-log-archive', {
    env: { account: org.logArchiveAccount, region: org.region },
    description: '組織の証跡の保存先（ログアーカイブ）',
    terminationProtection: true,
    org,
  });
  const organization = new OrganizationStack(scope, 'koutei-org-management', {
    env: { account: org.managementAccount, region: org.region },
    description: '組織（許可セット・SCP・組織の証跡）。管理アカウントにはワークロードを置かない',
    terminationProtection: true,
    org,
    prod,
    stg,
  });
  organization.addStackDependency(logArchive);
  return { organization, logArchive };
}
