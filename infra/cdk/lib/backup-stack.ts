import * as cdk from 'aws-cdk-lib';
import * as backup from 'aws-cdk-lib/aws-backup';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import type * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { names, type EnvConfig } from './config.js';

/** 鍵の管理者は CloudFormation の実行ロール（鍵の使用権は持たない。SEC-031・036）。ルートへの委任は書かない。 */
function keyAdminStatement(cfg: EnvConfig): iam.PolicyStatement {
  return new iam.PolicyStatement({
    sid: 'KeyAdminByCloudFormationExecutionRole',
    principals: [new iam.ArnPrincipal(names(cfg).cfnExecRoleArn)],
    actions: [
      'kms:Create*',
      'kms:Describe*',
      'kms:Enable*',
      'kms:List*',
      'kms:Put*',
      'kms:Update*',
      'kms:Revoke*',
      'kms:Disable*',
      'kms:Get*',
      'kms:Delete*',
      'kms:TagResource',
      'kms:UntagResource',
      'kms:ScheduleKeyDeletion',
      'kms:CancelKeyDeletion',
    ],
    resources: ['*'],
  });
}

/** 復旧ポイントの復元・コピー・参照を、AWS Backup のサービスロールと復元用のロール以外に拒否するボールトのポリシー。 */
function vaultAccessPolicy(cfg: EnvConfig): iam.PolicyStatement {
  const n = names(cfg);
  return new iam.PolicyStatement({
    sid: 'DenyRestoreAndCopyExceptBackupServiceAndRestoreRole',
    effect: iam.Effect.DENY,
    principals: [new iam.AnyPrincipal()],
    actions: [
      'backup:StartRestoreJob',
      'backup:StartCopyJob',
      'backup:GetRecoveryPointRestoreMetadata',
      'backup:DescribeRecoveryPoint',
      'backup:ListRecoveryPointsByBackupVault',
    ],
    resources: ['*'],
    conditions: {
      ArnNotEquals: { 'aws:PrincipalArn': [n.awsBackupRoleArn, n.restoreRoleArn] },
    },
  });
}

export interface BackupOsakaStackProps extends cdk.StackProps {
  cfg: EnvConfig;
}

/**
 * 大阪リージョン（バックアップ。ADR-004・010 5.、SEC-031・035）：
 * 論理バックアップの S3 バケット（KMS・オブジェクトロック・14日）と、AWS Backup のボールト（コピー先）。
 * ロール・鍵・バケットは名前で参照する（IAM はグローバル。先に東京の AppStack・AccessStack をデプロイする）。
 */
export class BackupOsakaStack extends cdk.Stack {
  readonly bucket: s3.Bucket;
  readonly bucketKey: kms.Key;
  readonly vault: backup.BackupVault | undefined;

  constructor(scope: Construct, id: string, props: BackupOsakaStackProps) {
    super(scope, id, props);
    const { cfg } = props;
    const n = names(cfg);
    const backupTaskRole = n.roleArn('backup-task');

    // ---- 論理バックアップ用の鍵：暗号化は backup タスクのロール、復号は復元用のロールだけ ----
    // （S3 の SSE-KMS のマルチパートのアップロードは、アップロードする側にも Decrypt が要るため backup タスクにも付ける。
    //   バケットポリシーが GetObject を拒否するため、これで中身を読めるようにはならない。stg で確認する）
    this.bucketKey = new kms.Key(this, 'LogicalBackupKey', {
      alias: `alias/${cfg.prefix}-logical-backup`,
      description: '夜間の論理バックアップ（大阪）。復号は prod-restore だけ',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      policy: new iam.PolicyDocument({
        statements: [
          keyAdminStatement(cfg),
          new iam.PolicyStatement({
            sid: 'BackupTaskEncrypt',
            principals: [new iam.ArnPrincipal(backupTaskRole)],
            actions: ['kms:GenerateDataKey*', 'kms:Encrypt', 'kms:Decrypt', 'kms:DescribeKey'],
            resources: ['*'],
          }),
          new iam.PolicyStatement({
            sid: 'RestoreRoleDecrypt',
            principals: [new iam.ArnPrincipal(n.restoreRoleArn)],
            actions: ['kms:Decrypt', 'kms:DescribeKey'],
            resources: ['*'],
          }),
        ],
      }),
    });

    this.bucket = new s3.Bucket(this, 'LogicalBackupBucket', {
      bucketName: n.logicalBackupBucket,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.bucketKey,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: true,
      objectLockEnabled: true,
      // 本番はコンプライアンスモード（14日。取り消せない）。stg はガバナンスモード
      objectLockDefaultRetention: cfg.isProd
        ? s3.ObjectLockRetention.compliance(cdk.Duration.days(cfg.dbBackupRetentionDays))
        : s3.ObjectLockRetention.governance(cdk.Duration.days(cfg.dbBackupRetentionDays)),
      lifecycleRules: [
        {
          id: 'expire-after-retention',
          expiration: cdk.Duration.days(cfg.dbBackupRetentionDays + 1),
          noncurrentVersionExpiration: cdk.Duration.days(1),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    // PutObject は backup タスクのロールだけ
    this.bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyPutExceptBackupTask',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:PutObject'],
        resources: [this.bucket.arnForObjects('*')],
        conditions: { ArnNotEquals: { 'aws:PrincipalArn': backupTaskRole } },
      }),
    );
    // GetObject は復元用のロールだけ。それ以外（ProdView・ProdOps・管理者を含む）は明示的に拒否（SEC-031）
    this.bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyGetExceptRestoreRole',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [this.bucket.arnForObjects('*')],
        conditions: { ArnNotEquals: { 'aws:PrincipalArn': n.restoreRoleArn } },
      }),
    );
    // SEC-035 ②：復元の取得は、復元用の一時タスクの接続元（NAT の固定 IP）からだけ。手元の端末から直接は取得させない（Exec の端末の出力・外向きの通信での持ち出しは防げない。SEC-125：残るリスクとして受け入れ）。
    // （大阪には VPC エンドポイントがなく aws:SourceVpce は使えないため、接続元 IP で代える。設計との差異：実装メモ）
    if (cfg.restoreSourceCidrs.length > 0) {
      this.bucket.addToResourcePolicy(
        new iam.PolicyStatement({
          sid: 'DenyGetFromOutsideRestoreTaskIp',
          effect: iam.Effect.DENY,
          principals: [new iam.AnyPrincipal()],
          actions: ['s3:GetObject', 's3:GetObjectVersion'],
          resources: [this.bucket.arnForObjects('*')],
          conditions: { NotIpAddress: { 'aws:SourceIp': cfg.restoreSourceCidrs } },
        }),
      );
    }

    // ---- AWS Backup のボールト（東京からのコピー先。ボールトロック） ----
    if (cfg.crossRegionBackup) {
      const vaultKey = new kms.Key(this, 'VaultKey', {
        alias: `alias/${cfg.prefix}-vault-osaka`,
        description:
          'AWS Backup のボールト（大阪）。暗号化・復号は AWS Backup のサービスロールと復元用のロールだけ',
        enableKeyRotation: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        policy: new iam.PolicyDocument({
          statements: [
            keyAdminStatement(cfg),
            new iam.PolicyStatement({
              sid: 'AwsBackupServiceRole',
              principals: [new iam.ArnPrincipal(n.awsBackupRoleArn)],
              actions: [
                'kms:Encrypt',
                'kms:Decrypt',
                'kms:ReEncrypt*',
                'kms:GenerateDataKey*',
                'kms:DescribeKey',
                'kms:CreateGrant',
              ],
              resources: ['*'],
            }),
            new iam.PolicyStatement({
              sid: 'RestoreRoleDecrypt',
              principals: [new iam.ArnPrincipal(n.restoreRoleArn)],
              actions: ['kms:Decrypt', 'kms:DescribeKey', 'kms:CreateGrant'],
              resources: ['*'],
            }),
          ],
        }),
      });
      this.vault = new backup.BackupVault(this, 'Vault', {
        backupVaultName: n.osakaVaultName,
        encryptionKey: vaultKey,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        lockConfiguration: cfg.vaultLock
          ? {
              minRetention: cdk.Duration.days(cfg.dbBackupRetentionDays),
              // 冷却期間（この間は取り消せる。過ぎると取り消せない）。最初のデプロイの後、内容を確認する
              changeableFor: cdk.Duration.days(3),
            }
          : undefined,
      });
      this.vault.addToAccessPolicy(vaultAccessPolicy(cfg));
    }
  }
}

export interface BackupStackProps extends cdk.StackProps {
  cfg: EnvConfig;
  db: rds.DatabaseInstance;
}

/**
 * 東京リージョンのバックアップ計画（ADR-004）：毎日 23:00（日本時間）に RDS のスナップショットを取り、
 * 大阪のボールトへコピー（保持14日）。ボールトはコンプライアンスモードのロック（prod）。
 */
export class BackupStack extends cdk.Stack {
  readonly vault: backup.BackupVault;
  readonly plan: backup.BackupPlan;

  constructor(scope: Construct, id: string, props: BackupStackProps) {
    super(scope, id, props);
    const { cfg, db } = props;
    const n = names(cfg);

    const vaultKey = new kms.Key(this, 'VaultKey', {
      alias: `alias/${cfg.prefix}-vault`,
      description:
        'AWS Backup のボールト（東京）。使用は AWS Backup のサービスロールと復元用のロールだけ',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      policy: new iam.PolicyDocument({
        statements: [
          keyAdminStatement(cfg),
          new iam.PolicyStatement({
            sid: 'AwsBackupServiceRole',
            principals: [new iam.ArnPrincipal(n.awsBackupRoleArn)],
            actions: [
              'kms:Encrypt',
              'kms:Decrypt',
              'kms:ReEncrypt*',
              'kms:GenerateDataKey*',
              'kms:DescribeKey',
              'kms:CreateGrant',
            ],
            resources: ['*'],
          }),
          new iam.PolicyStatement({
            sid: 'RestoreRoleDecrypt',
            principals: [new iam.ArnPrincipal(n.restoreRoleArn)],
            actions: ['kms:Decrypt', 'kms:DescribeKey', 'kms:CreateGrant'],
            resources: ['*'],
          }),
        ],
      }),
    });
    this.vault = new backup.BackupVault(this, 'Vault', {
      backupVaultName: n.tokyoVaultName,
      encryptionKey: vaultKey,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lockConfiguration: cfg.vaultLock
        ? {
            minRetention: cdk.Duration.days(cfg.dbBackupRetentionDays),
            changeableFor: cdk.Duration.days(3),
          }
        : undefined,
    });
    this.vault.addToAccessPolicy(vaultAccessPolicy(cfg));

    const osakaVault = backup.BackupVault.fromBackupVaultArn(this, 'OsakaVault', n.osakaVaultArn);
    this.plan = new backup.BackupPlan(this, 'Plan', {
      backupPlanName: `${cfg.prefix}-daily`,
      backupPlanRules: [
        new backup.BackupPlanRule({
          ruleName: 'daily-2300-jst',
          backupVault: this.vault,
          // 毎日 23:00（日本時間）＝ 14:00（UTC）。保守時間帯（NFR-006）
          scheduleExpression: events.Schedule.cron({ minute: '0', hour: '14' }),
          startWindow: cdk.Duration.hours(1),
          completionWindow: cdk.Duration.hours(3),
          deleteAfter: cdk.Duration.days(cfg.dbBackupRetentionDays),
          copyActions: cfg.crossRegionBackup
            ? [
                {
                  destinationBackupVault: osakaVault,
                  deleteAfter: cdk.Duration.days(cfg.dbBackupRetentionDays),
                },
              ]
            : undefined,
        }),
      ],
    });
    this.plan.addSelection('Db', {
      backupSelectionName: `${cfg.prefix}-db`,
      resources: [backup.BackupResource.fromRdsDatabaseInstance(db)],
      role: iam.Role.fromRoleArn(this, 'AwsBackupRole', n.awsBackupRoleArn, { mutable: false }),
    });
  }
}
