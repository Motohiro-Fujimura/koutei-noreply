import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import { names, ssoRoleArnPattern, type EnvConfig } from './config.js';
import type { NetworkStack } from './network-stack.js';

export interface DataStackProps extends cdk.StackProps {
  cfg: EnvConfig;
  network: NetworkStack;
}

/** アプリ・一時タスクが読むシークレットの「入れ物」。値は人が登録する（コード・文書に置かない）。 */
export const SECRET_KEYS = [
  'appDatabaseUrl', // app_user（app・purge）
  'ownerDatabaseUrl', // app_owner（migrate だけ）
  'backupDatabaseUrl', // app_backup（backup だけ）
  'loginKeyHmacKey',
  'enrollCodeHmacKey',
  'totpEncryptionKeys',
] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

const SECRET_PATHS: Record<SecretKey, string> = {
  appDatabaseUrl: 'app/database-url',
  ownerDatabaseUrl: 'db/app-owner-url',
  backupDatabaseUrl: 'db/app-backup-url',
  loginKeyHmacKey: 'app/login-key-hmac-key',
  enrollCodeHmacKey: 'app/enroll-code-hmac-key',
  totpEncryptionKeys: 'app/totp-encryption-keys',
};

/**
 * データ層（ADR-004・007・010、データ編 2.11）：KMS 鍵、RDS for PostgreSQL 17、シークレットの入れ物、
 * 監査系のロググループ。
 */
export class DataStack extends cdk.Stack {
  readonly dbKey: kms.Key;
  readonly secretsKey: kms.Key;
  readonly auditKey: kms.Key;
  readonly db: rds.DatabaseInstance;
  readonly secrets: Record<SecretKey, secretsmanager.ISecret>;
  readonly auditLogGroup: logs.LogGroup;
  readonly execLogGroup: logs.LogGroup;
  readonly postgresLogGroup: logs.LogGroup;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    const { cfg, network } = props;
    const n = names(cfg);
    const removal = cfg.isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY;

    // ---- KMS 鍵 ----
    this.dbKey = new kms.Key(this, 'DbKey', {
      alias: `alias/${cfg.prefix}-db`,
      description: 'RDS の暗号化・マスターシークレット',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    this.secretsKey = new kms.Key(this, 'SecretsKey', {
      alias: `alias/${cfg.prefix}-secrets`,
      description: 'アプリ・一時タスクのシークレット（DB 接続情報・HMAC 鍵・TOTP 暗号化鍵）',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // 監査系のログ（pgaudit・ECS Exec の記録・監査ログの写し）の鍵（ADR-010 5.、SEC-031・036）。
    // アカウントのルートへの委任は書かない。復号は ProdAudit だけ。鍵の管理は CloudFormation の実行ロール
    // （これを入れないと鍵を管理できなくなる。SEC-036）。
    const auditPolicy = new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          sid: 'KeyAdminByCloudFormationExecutionRole',
          principals: [new iam.ArnPrincipal(n.cfnExecRoleArn)],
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
        }),
        new iam.PolicyStatement({
          sid: 'CloudWatchLogsService',
          principals: [new iam.ServicePrincipal(`logs.${cfg.region}.amazonaws.com`)],
          actions: [
            'kms:Encrypt*',
            'kms:Decrypt*',
            'kms:ReEncrypt*',
            'kms:GenerateDataKey*',
            'kms:Describe*',
          ],
          resources: ['*'],
          conditions: {
            ArnLike: {
              'kms:EncryptionContext:aws:logs:arn': `arn:aws:logs:${cfg.region}:${cfg.account}:log-group:*`,
            },
            StringEquals: { 'aws:SourceAccount': cfg.account },
          },
        }),
        new iam.PolicyStatement({
          sid: 'DecryptOnlyProdAudit',
          principals: [new iam.AnyPrincipal()],
          actions: ['kms:Decrypt', 'kms:DescribeKey'],
          resources: ['*'],
          conditions: {
            ArnLike: {
              'aws:PrincipalArn': ssoRoleArnPattern(cfg.account, cfg.ssoRegion, 'ProdAudit'),
            },
          },
        }),
      ],
    });
    this.auditKey = new kms.Key(this, 'AuditLogKey', {
      alias: `alias/${cfg.prefix}-audit-logs`,
      description: 'pgaudit・ECS Exec の記録・監査ログの写し（復号は ProdAudit だけ）',
      enableKeyRotation: true,
      policy: auditPolicy,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // ---- 監査系のロググループ（専用の鍵、1年。ADR-007） ----
    this.auditLogGroup = new logs.LogGroup(this, 'AuditLogGroup', {
      logGroupName: n.auditLogGroup,
      retention: logs.RetentionDays.ONE_YEAR,
      encryptionKey: this.auditKey,
      removalPolicy: removal,
    });
    this.execLogGroup = new logs.LogGroup(this, 'EcsExecLogGroup', {
      logGroupName: n.execLogGroup,
      retention: logs.RetentionDays.ONE_YEAR,
      encryptionKey: this.auditKey,
      removalPolicy: removal,
    });
    // RDS が書き出す PostgreSQL のログ（pgaudit を含む）。RDS が作る前に、名前を決めて作っておく。
    this.postgresLogGroup = new logs.LogGroup(this, 'PostgresLogGroup', {
      logGroupName: n.rdsPostgresLogGroup,
      retention: logs.RetentionDays.ONE_YEAR,
      encryptionKey: this.auditKey,
      removalPolicy: removal,
    });
    const upgradeLogGroup = new logs.LogGroup(this, 'PostgresUpgradeLogGroup', {
      logGroupName: n.rdsUpgradeLogGroup,
      retention: logs.RetentionDays.ONE_YEAR,
      removalPolicy: removal,
    });

    // ---- RDS ----
    const parameterGroup = new rds.ParameterGroup(this, 'ParameterGroup', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_17 }),
      description: `${cfg.prefix}：TLS 必須・pgaudit`,
      parameters: {
        'rds.force_ssl': '1',
        shared_preload_libraries: 'pgaudit',
        // 文の記録は DDL とロール操作だけ（全文を残さない）。app_ops・app_bootstrap は運用手順で
        // `ALTER ROLE … SET pgaudit.log = 'all'`・`pgaudit.log_parameter = off` を設定する（SEC-028・データ編 2.11）。
        'pgaudit.log': 'ddl,role',
        'pgaudit.log_parameter': 'off',
        log_connections: '1',
        log_disconnections: '1',
        // バインドパラメータの値をログに出さない（SEC-116）。調査のために文のログの設定を変えても、値は出ない
        log_parameter_max_length: '0',
        log_parameter_max_length_on_error: '0',
      },
    });

    this.db = new rds.DatabaseInstance(this, 'Db', {
      instanceIdentifier: n.dbIdentifier,
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_17 }),
      instanceType: new ec2.InstanceType(cfg.dbInstanceClass),
      databaseName: 'koutei',
      vpc: network.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [network.dbSg],
      publiclyAccessible: false,
      multiAz: cfg.dbMultiAz,
      allocatedStorage: cfg.dbAllocatedStorageGiB,
      maxAllocatedStorage: cfg.dbMaxAllocatedStorageGiB,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      storageEncryptionKey: this.dbKey,
      // マスターのパスワードは RDS が Secrets Manager で管理（自動ローテーション）。日常の作業では使わない。
      credentials: rds.Credentials.fromUsername('dbadmin', { encryptionKey: this.dbKey }),
      manageMasterUserPassword: true,
      iamAuthentication: true,
      parameterGroup,
      deletionProtection: cfg.deletionProtection,
      removalPolicy: cfg.isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.SNAPSHOT,
      // バックアップ：保持14日、23:00〜23:30（日本時間）＝ 14:00〜14:30（UTC）。ADR-004。
      backupRetention: cdk.Duration.days(cfg.dbBackupRetentionDays),
      preferredBackupWindow: '14:00-14:30',
      // 保守：月曜 2:00〜2:30（日本時間）＝ 日曜 17:00〜17:30（UTC）。保守時間帯の中。
      preferredMaintenanceWindow: 'Sun:17:00-Sun:17:30',
      autoMinorVersionUpgrade: true,
      copyTagsToSnapshot: true,
      enablePerformanceInsights: true,
      performanceInsightEncryptionKey: this.dbKey,
      cloudwatchLogsExports: ['postgresql', 'upgrade'],
    });
    this.db.node.addDependency(this.postgresLogGroup, upgradeLogGroup);

    // ---- シークレットの入れ物（値は人が登録。CDK・リポジトリには値を置かない） ----
    const secrets = {} as Record<SecretKey, secretsmanager.ISecret>;
    for (const key of SECRET_KEYS) {
      const cfn = new secretsmanager.CfnSecret(this, `Secret-${key}`, {
        name: `${cfg.prefix}/${SECRET_PATHS[key]}`,
        description: `${key}（値は運用手順書の手順で登録する。リポジトリには置かない）`,
        kmsKeyId: this.secretsKey.keyArn,
      });
      cfn.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
      secrets[key] = secretsmanager.Secret.fromSecretAttributes(this, `Secret-${key}-ref`, {
        // 鍵（secretsKey）の使用は、読む側のロールの IAM ポリシーで許可する（鍵ポリシーに他のスタックのロールを
        // 書くと、スタック間の循環参照になるため）
        secretCompleteArn: cfn.ref,
      });
    }
    this.secrets = secrets;

    new cdk.CfnOutput(this, 'DbEndpoint', { value: this.db.dbInstanceEndpointAddress });
    // rds-db:connect の資源を、この DB だけに限るための ID（SEC-119）。組織のスタックのデプロイで
    // コンテキスト prodDbResourceId（stg は dbResourceId）として渡す
    new cdk.CfnOutput(this, 'DbResourceId', { value: this.db.instanceResourceId ?? '' });
  }
}
