import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import { names, ssoRoleArnPattern, type EnvConfig } from './config.js';
import type { DataStack } from './data-stack.js';

export interface AccessStackProps extends cdk.StackProps {
  cfg: EnvConfig;
  data: DataStack;
  /** このスタック（アプリのスタック）の名前。CI が出力（タスク定義の版の ARN）を読む。 */
  appStackName: string;
  /** restore のタスク定義の版の ARN（AppStack の出力 RestoreTaskDefinitionArn）。復元用ロールの RunTask・Exec の資源（SEC-126）。 */
  restoreTaskDefinitionArn: string;
}

const OIDC_HOST = 'token.actions.githubusercontent.com';

/**
 * ワークロードのアカウントの権限（ADR-006・010、SEC-023・029・030・035・037）。
 * GitHub Actions の OIDC ロール（リリース用・インフラ用）、復元用のロール（prod-restore）、AWS Backup のサービスロール。
 * 人の入口（許可セット）は組織のスタック（OrganizationStack）。ここでは許可セットのロールを前方一致で参照する。
 */
export class AccessStack extends cdk.Stack {
  readonly releaseRole: iam.Role;
  readonly infraRole: iam.Role;
  readonly restoreRole: iam.Role;
  readonly awsBackupRole: iam.Role;

  constructor(scope: Construct, id: string, props: AccessStackProps) {
    super(scope, id, props);
    const { cfg, data, appStackName, restoreTaskDefinitionArn } = props;
    const n = names(cfg);
    const acct = cfg.account;
    const r = cfg.region;
    // 資源は名前から作る ARN で指定する（スタック間の参照を増やさない）
    const clusterArn = `arn:aws:ecs:${r}:${acct}:cluster/${n.clusterName}`;
    const repoArn = `arn:aws:ecr:${r}:${acct}:repository/${cfg.prefix}-app`;
    const jobsLogGroupArn = `arn:aws:logs:${r}:${acct}:log-group:${n.jobsLogGroup}`;

    // ---- GitHub の OIDC プロバイダー（アカウントに1つ。すでにあるなら createOidcProvider=false） ----
    const providerArn = `arn:aws:iam::${acct}:oidc-provider/${OIDC_HOST}`;
    if (cfg.createOidcProvider) {
      new iam.CfnOIDCProvider(this, 'GitHubOidc', {
        url: `https://${OIDC_HOST}`,
        clientIdList: ['sts.amazonaws.com'],
      });
    }
    /**
     * 信頼ポリシー：aud と sub（リポジトリ＋ GitHub の environment）に固定。ブランチ・PR の実行からは引き受けられない。
     * 追加の条件（SEC-124。設定したときだけ）：repository_id（リポジトリの数値 ID）、job_workflow_ref（ロールを使ってよい
     * ワークフローのファイルと ref）。同じリポジトリの別のワークフローが、承認を経て同じロールを使う経路を狭める。
     */
    const trust = (environment: string, workflowRef: string | undefined) => {
      const equals: Record<string, string> = {
        [`${OIDC_HOST}:aud`]: 'sts.amazonaws.com',
        [`${OIDC_HOST}:sub`]: `repo:${cfg.githubRepo}:environment:${environment}`,
      };
      if (cfg.githubRepositoryId !== undefined) {
        equals[`${OIDC_HOST}:repository_id`] = cfg.githubRepositoryId;
      }
      if (workflowRef !== undefined) equals[`${OIDC_HOST}:job_workflow_ref`] = workflowRef;
      return new iam.FederatedPrincipal(
        providerArn,
        { StringEquals: equals },
        'sts:AssumeRoleWithWebIdentity',
      );
    };
    const stateMachineArn = (name: string) => `arn:aws:states:${r}:${acct}:stateMachine:${name}`;
    const executionArn = (name: string) => `arn:aws:states:${r}:${acct}:execution:${name}:*`;

    // ---- リリース用（gha-release-<env>）：ADR-010 3. の 2. ----
    this.releaseRole = new iam.Role(this, 'ReleaseRole', {
      roleName: `gha-release-${cfg.envName}`,
      assumedBy: trust(cfg.githubReleaseEnvironment, cfg.githubReleaseWorkflowRef),
      maxSessionDuration: cdk.Duration.hours(1),
      description:
        'GitHub Actions (release): ECR push and StartExecution of the migrate and smoke state machines only',
    });
    const rel = this.releaseRole;
    rel.addToPolicy(
      new iam.PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }),
    );
    rel.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'ecr:BatchCheckLayerAvailability',
          'ecr:BatchGetImage',
          'ecr:CompleteLayerUpload',
          'ecr:DescribeImages',
          'ecr:GetDownloadUrlForLayer',
          'ecr:InitiateLayerUpload',
          'ecr:PutImage',
          'ecr:UploadLayerPart',
        ],
        resources: [repoArn],
      }),
    );
    // migrate・smoke の起動は、CDK が作る Step Functions のステートマシンに任せる（SEC-106・110、RV6-002）。
    // リリースのロールは StartExecution（と結果の参照）だけで、ecs:RunTask・iam:PassRole・RegisterTaskDefinition・UpdateService を
    // 持たない。起動するタスク定義の版（ARN）・上書きなし・サブネットはステートマシンの定義に固定され、実行の入力は参照されない。
    // app の版の登録・サービスの更新は、production-infra の承認を経た cdk deploy（appImageDigest）が行う（RV6-001）。
    rel.addToPolicy(
      new iam.PolicyStatement({
        sid: 'StartMigrateAndSmokeStateMachinesOnly',
        actions: ['states:StartExecution'],
        resources: [
          stateMachineArn(n.migrateStateMachineName),
          stateMachineArn(n.smokeStateMachineName),
        ],
      }),
    );
    rel.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadTheResultOfThoseExecutions',
        actions: ['states:DescribeExecution', 'states:GetExecutionHistory'],
        resources: [executionArn(n.migrateStateMachineName), executionArn(n.smokeStateMachineName)],
      }),
    );
    rel.addToPolicy(
      new iam.PolicyStatement({
        actions: ['ecs:DescribeServices', 'ecs:DescribeTasks', 'ecs:ListTasks'],
        resources: ['*'],
        conditions: { ArnEquals: { 'ecs:cluster': clusterArn } },
      }),
    );
    rel.addToPolicy(
      new iam.PolicyStatement({
        actions: ['cloudformation:DescribeStacks'],
        resources: [`arn:aws:cloudformation:${r}:${acct}:stack/${appStackName}/*`],
      }),
    );
    rel.addToPolicy(
      new iam.PolicyStatement({
        actions: ['logs:GetLogEvents', 'logs:FilterLogEvents'],
        resources: [jobsLogGroupArn, `${jobsLogGroupArn}:*`],
      }),
    );
    // 持たない権限を明示（拒否の保険）：秘密・DB 接続・Exec・ops の起動・検知の仕組みの変更（SEC-023・029・030・037）
    rel.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        actions: [
          'secretsmanager:GetSecretValue',
          'kms:Decrypt',
          'rds-db:connect',
          'ecs:ExecuteCommand',
          'events:PutRule',
          'events:DeleteRule',
          'events:DisableRule',
          'events:PutTargets',
          'events:RemoveTargets',
          'lambda:UpdateFunctionCode',
          'lambda:UpdateFunctionConfiguration',
          'lambda:DeleteFunction',
          'sns:SetTopicAttributes',
          'sns:DeleteTopic',
          'sns:Subscribe',
          'sns:Unsubscribe',
        ],
        resources: ['*'],
      }),
    );
    // 持たない権限の明示（拒否の保険）：タスクの起動・タスク定義の登録・サービスの更新・ロールの受け渡し・ステートマシンの変更
    rel.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        actions: [
          'ecs:RunTask',
          'ecs:StartTask',
          'ecs:RegisterTaskDefinition',
          'ecs:DeregisterTaskDefinition',
          'ecs:UpdateService',
          'ecs:CreateService',
          'ecs:StopTask',
          'iam:PassRole',
          'states:CreateStateMachine',
          'states:UpdateStateMachine',
          'states:DeleteStateMachine',
          'states:StartSyncExecution',
        ],
        resources: ['*'],
      }),
    );

    // ---- インフラ用（gha-infra-<env>）：CDK の bootstrap のロールを引き受けるだけ（ADR-010 3. の 4.） ----
    this.infraRole = new iam.Role(this, 'InfraRole', {
      roleName: `gha-infra-${cfg.envName}`,
      assumedBy: trust(cfg.githubInfraEnvironment, cfg.githubInfraWorkflowRef),
      maxSessionDuration: cdk.Duration.hours(1),
      description: 'GitHub Actions (infra): assumes the CDK bootstrap roles only',
    });
    const q = cfg.bootstrapQualifier;
    this.infraRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['sts:AssumeRole'],
        resources: [
          'deploy-role',
          'file-publishing-role',
          'image-publishing-role',
          'lookup-role',
        ].map((kind) => `arn:aws:iam::${acct}:role/cdk-${q}-${kind}-${acct}-${r}`),
      }),
    );
    this.infraRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['cloudformation:DescribeStacks'],
        resources: [`arn:aws:cloudformation:${r}:${acct}:stack/${cfg.prefix}-*/*`],
      }),
    );

    // ---- AWS Backup のサービスロール ----
    this.awsBackupRole = new iam.Role(this, 'AwsBackupRole', {
      roleName: n.awsBackupRoleName,
      assumedBy: new iam.ServicePrincipal('backup.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSBackupServiceRolePolicyForBackup',
        ),
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSBackupServiceRolePolicyForRestores',
        ),
      ],
    });

    // 暗号化された RDS のスナップショットを取る・コピーするための鍵の使用（RDS の鍵。IAM 側の許可）
    this.awsBackupRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'kms:Decrypt',
          'kms:DescribeKey',
          'kms:CreateGrant',
          'kms:GenerateDataKey*',
          'kms:ReEncrypt*',
        ],
        resources: [data.dbKey.keyArn],
      }),
    );

    // ---- 復元用のロール（prod-restore。SEC-031・035） ----
    // 引き受けられるのは ProdRestore・BreakGlass の許可セットだけ（ProdOps は不可）。引き受けは EventBridge → SNS で即時に通知（MonitoringStack）。
    this.restoreRole = new iam.Role(this, 'RestoreRole', {
      roleName: n.restoreRoleName,
      assumedBy: new iam.CompositePrincipal(
        // 人：ProdRestore・BreakGlass の許可セットだけ。東京のエンドポイントの呼び出しに限る（SEC-111：STS のグローバル
        // エンドポイントの呼び出しは us-east-1 に記録され、東京の EventBridge の通知に届かないため、リージョン指定を求める）
        new iam.PrincipalWithConditions(new iam.AccountPrincipal(acct), {
          ArnLike: {
            'aws:PrincipalArn': [
              ssoRoleArnPattern(acct, cfg.ssoRegion, 'ProdRestore'),
              ssoRoleArnPattern(acct, cfg.ssoRegion, 'BreakGlass'),
            ],
          },
          StringEquals: { 'aws:RequestedRegion': cfg.region },
        }),
        // 復元の作業の入れ物（restore ファミリー。VPC の中から論理バックアップを取得する。RV6-009）
        // 引き受けられるのは、このクラスターのタスクだけ（SEC-126：aws:SourceArn）
        new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
          conditions: {
            StringEquals: { 'aws:SourceAccount': acct },
            ArnLike: { 'aws:SourceArn': `arn:aws:ecs:${r}:${acct}:task/${n.clusterName}/*` },
          },
        }),
      ),
      maxSessionDuration: cdk.Duration.hours(1),
      description:
        'Data restore role: assumable by the ProdRestore and BreakGlass permission sets only',
    });
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:ListBucket'],
        resources: [
          `arn:aws:s3:::${n.logicalBackupBucket}`,
          `arn:aws:s3:::${n.logicalBackupBucket}/*`,
        ],
      }),
    );
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'backup:StartRestoreJob',
          'backup:DescribeRestoreJob',
          'backup:DescribeRecoveryPoint',
          'backup:ListRecoveryPointsByBackupVault',
          'backup:GetRecoveryPointRestoreMetadata',
          'rds:RestoreDBInstanceFromDBSnapshot',
          'rds:RestoreDBInstanceToPointInTime',
          'rds:Describe*',
        ],
        resources: ['*'],
      }),
    );
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['iam:PassRole'],
        resources: [this.awsBackupRole.roleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'backup.amazonaws.com' } },
      }),
    );
    // 復元の作業の入れ物（restore ファミリー）を起動して入る（RV6-009）：取得の元は NAT の固定 IP だけに許してあるため、
    // VPC の中のこのタスクから取得する。このロール自身をタスクロールにするので、PassRole の対象は restore の実行ロールと自分自身。
    // 版の ARN（その cdk deploy が登録した版。SEC-126）。ファミリー全体（:*）にしない
    const restoreTaskDefs = restoreTaskDefinitionArn;
    const restoreTasks = `arn:aws:ecs:${r}:${acct}:task/${n.clusterName}/*`;
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'RunRestoreTaskOnly',
        actions: ['ecs:RunTask'],
        resources: [restoreTaskDefs],
        conditions: { ArnEquals: { 'ecs:cluster': clusterArn } },
      }),
    );
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ExecAndStopRestoreTaskOnly',
        actions: ['ecs:ExecuteCommand', 'ecs:StopTask'],
        resources: [restoreTasks],
        conditions: {
          ArnEquals: { 'ecs:cluster': clusterArn },
          ArnLike: { 'ecs:task-definition': restoreTaskDefs },
        },
      }),
    );
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PassRestoreRolesOnly',
        actions: ['iam:PassRole'],
        resources: [n.roleArn('restore-exec'), n.restoreRoleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
      }),
    );
    // ECS Exec のセッション（タスクロールとして使う）と、Exec の記録（専用のロググループ）
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ExecChannels',
        actions: [
          'ssmmessages:CreateControlChannel',
          'ssmmessages:CreateDataChannel',
          'ssmmessages:OpenControlChannel',
          'ssmmessages:OpenDataChannel',
        ],
        resources: ['*'],
      }),
    );
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'WriteExecRecord',
        actions: ['logs:CreateLogStream', 'logs:DescribeLogStreams', 'logs:PutLogEvents'],
        resources: [data.execLogGroup.logGroupArn, `${data.execLogGroup.logGroupArn}:*`],
      }),
    );
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DescribeTasks',
        actions: ['ecs:DescribeTasks', 'ecs:ListTasks', 'ecs:DescribeTaskDefinition'],
        resources: ['*'],
      }),
    );
    // 持ち出しにつながる操作は持たない（SEC-035。SCP でも禁止）
    this.restoreRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        actions: [
          'rds:ModifyDBSnapshotAttribute',
          'rds:CopyDBSnapshot',
          'rds:StartExportTask',
          'backup:StartCopyJob',
          'ec2:ModifySnapshotAttribute',
        ],
        resources: ['*'],
      }),
    );

    new cdk.CfnOutput(this, 'ReleaseRoleArn', { value: this.releaseRole.roleArn });
    new cdk.CfnOutput(this, 'InfraRoleArn', { value: this.infraRole.roleArn });
  }
}
