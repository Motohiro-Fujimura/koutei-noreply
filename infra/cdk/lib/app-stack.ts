import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as route53Targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import type { Construct } from 'constructs';
import { names, ssoRoleArnPattern, type EnvConfig } from './config.js';
import type { DataStack, SecretKey } from './data-stack.js';
import { CONTAINER_USER, JOBS, PURGE_HOURLY_COMMAND, RDS_CA_BUNDLE, WEB_DIST_DIR } from './jobs.js';
import { APP_PORT, TEST_LISTENER_PORT, type NetworkStack } from './network-stack.js';

export interface AppStackProps extends cdk.StackProps {
  cfg: EnvConfig;
  network: NetworkStack;
  data: DataStack;
}

type Family = keyof ReturnType<typeof names>['families'];

/**
 * アプリ層（ADR-001・004・006・010）：ECR、ECS クラスター、ALB、タスク定義（app・migrate・smoke・ops・
 * backup・purge。ファミリーごとに実行ロール・タスクロールを分ける）、ブルー/グリーンのサービス、
 * 定期処理（EventBridge Scheduler）。
 */
export class AppStack extends cdk.Stack {
  readonly repo: ecr.Repository;
  readonly cluster: ecs.Cluster;
  readonly alb: elbv2.ApplicationLoadBalancer;
  readonly blueTargetGroup: elbv2.ApplicationTargetGroup;
  readonly greenTargetGroup: elbv2.ApplicationTargetGroup;
  readonly service: ecs.FargateService;
  readonly taskDefs = {} as Record<Family, ecs.FargateTaskDefinition>;
  readonly executionRoles = {} as Record<Family, iam.Role>;
  /** restore のタスクロールは、AccessStack の復元用ロール（名前で参照する）。 */
  readonly taskRoles = {} as Record<Exclude<Family, 'restore'>, iam.Role> &
    Record<'restore', iam.IRole>;
  /** migrate・smoke の起動を任されたステートマシン（リリースのロールは StartExecution だけ。SEC-106）。 */
  readonly migrateStateMachine: sfn.StateMachine;
  readonly smokeStateMachine: sfn.StateMachine;
  readonly stateMachineRoles = {} as Record<'migrate' | 'smoke', iam.Role>;
  /** Scheduler が RunTask に失敗したときの送り先（アラームの対象。RV6-003）。 */
  readonly schedulerDlq: sqs.Queue;
  readonly appLogGroup: logs.LogGroup;
  readonly jobsLogGroup: logs.LogGroup;
  readonly accessLogBucket: s3.Bucket;
  readonly testListenerRule: elbv2.ApplicationListenerRule;

  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, props);
    const { cfg, network, data } = props;
    const n = names(cfg);
    const removal = cfg.isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY;

    // ---- ECR（タグの上書きを禁止。push できるのは main のビルドだけ。SEC-038） ----
    this.repo = new ecr.Repository(this, 'Repo', {
      repositoryName: `${cfg.prefix}-app`,
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      imageScanOnPush: true,
      encryption: ecr.RepositoryEncryption.AES_256,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          rulePriority: 1,
          description: 'タグなしは14日で削除',
          tagStatus: ecr.TagStatus.UNTAGGED,
          maxImageAge: cdk.Duration.days(14),
        },
        {
          rulePriority: 2,
          description: '直近50個を残す',
          tagStatus: ecr.TagStatus.ANY,
          maxImageCount: 50,
        },
      ],
    });
    // app とジョブでダイジェストを分ける（RV6-001）。ジョブ用だけを変えても app のタスク定義は変わらない
    const appImage = ecs.ContainerImage.fromRegistry(
      `${this.repo.repositoryUri}@${cfg.appImageDigest}`,
    );
    const jobsImage = ecs.ContainerImage.fromRegistry(
      `${this.repo.repositoryUri}@${cfg.jobsImageDigest}`,
    );

    // ---- ログ ----
    this.appLogGroup = new logs.LogGroup(this, 'AppLogGroup', {
      logGroupName: n.appLogGroup,
      retention: logs.RetentionDays.THREE_MONTHS, // 90日（NFR-013）
      removalPolicy: removal,
    });
    this.jobsLogGroup = new logs.LogGroup(this, 'JobsLogGroup', {
      logGroupName: n.jobsLogGroup,
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: removal,
    });

    // ---- クラスター（ECS Exec の記録は専用のロググループ。SEC-028） ----
    this.cluster = new ecs.Cluster(this, 'Cluster', {
      clusterName: n.clusterName,
      vpc: network.vpc,
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
      executeCommandConfiguration: {
        logging: ecs.ExecuteCommandLogging.OVERRIDE,
        logConfiguration: {
          cloudWatchLogGroup: data.execLogGroup,
          cloudWatchEncryptionEnabled: true,
        },
      },
    });

    // ---- ロール（ファミリーごとに分ける。ADR-010 3. の表） ----
    const families = Object.keys(n.families) as Family[];
    for (const f of families) {
      this.executionRoles[f] = new iam.Role(this, `${f}ExecRole`, {
        roleName: n.roleName(`${f}-exec`),
        assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
          conditions: { StringEquals: { 'aws:SourceAccount': cfg.account } },
        }),
        description: `Execution role of the ${f} task (image pull, logs, secret injection)`,
      });
      this.repo.grantPull(this.executionRoles[f]);
      if (f === 'restore') {
        // 復元の作業：復元用ロール（AccessStack）をタスクロールにする。バケットポリシーが復元用ロールだけに GetObject を
        // 許し、かつ接続元が NAT の固定 IP だけなので、VPC の中から取得させるにはこのロールのタスクが要る（RV6-009）
        this.taskRoles[f] = iam.Role.fromRoleArn(this, 'RestoreTaskRoleRef', n.restoreRoleArn, {
          mutable: false,
        });
        continue;
      }
      this.taskRoles[f] = new iam.Role(this, `${f}TaskRole`, {
        roleName: n.roleName(`${f}-task`),
        assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
          conditions: { StringEquals: { 'aws:SourceAccount': cfg.account } },
        }),
        description: `Task role of the ${f} task (runtime permissions; none by default)`,
      });
    }
    // 秘密を注入するタスクの実行ロールだけに、秘密の鍵の復号を許す（Secrets Manager 経由に限る）
    for (const f of ['app', 'migrate', 'backup', 'purge'] as const) {
      this.executionRoles[f].addToPolicy(
        new iam.PolicyStatement({
          actions: ['kms:Decrypt'],
          resources: [data.secretsKey.keyArn],
          conditions: {
            StringEquals: { 'kms:ViaService': `secretsmanager.${cfg.region}.amazonaws.com` },
          },
        }),
      );
    }
    // app のタスクロールは何も持たない（AWS の API を呼ばない）。監査ログの写し（SEC-012）は、アプリが標準出力に出した
    // `audit` 付きの行を、MonitoringStack の購読フィルター＋ Lambda が別のロググループ（専用の鍵・1年）へ写す。
    // アプリのロールに書き込みの権限を持たせない（実装メモ B-126：振り分けは基盤）。
    // ops：ECS Exec のための最小権限だけ。rds-db:connect・シークレットは持たない（SEC-024・029）
    this.taskRoles.ops.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'ssmmessages:CreateControlChannel',
          'ssmmessages:CreateDataChannel',
          'ssmmessages:OpenControlChannel',
          'ssmmessages:OpenDataChannel',
        ],
        resources: ['*'],
      }),
    );
    this.taskRoles.ops.addToPolicy(
      new iam.PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:DescribeLogStreams', 'logs:PutLogEvents'],
        resources: [data.execLogGroup.logGroupArn, `${data.execLogGroup.logGroupArn}:*`],
      }),
    );
    this.taskRoles.ops.addToPolicy(
      new iam.PolicyStatement({ actions: ['logs:DescribeLogGroups'], resources: ['*'] }),
    );
    // backup：大阪のバケットへの書き込みだけ（鍵の使用は大阪の鍵ポリシーで許可）
    this.taskRoles.backup.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject', 's3:AbortMultipartUpload'],
        resources: [`arn:aws:s3:::${n.logicalBackupBucket}/*`],
      }),
    );

    // ---- タスク定義 ----
    const mkTaskDef = (f: Family, cpu: number, memoryMiB: number) =>
      new ecs.FargateTaskDefinition(this, `${f}TaskDef`, {
        family: n.families[f],
        cpu,
        memoryLimitMiB: memoryMiB,
        runtimePlatform: {
          cpuArchitecture: ecs.CpuArchitecture.ARM64,
          operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
        },
        executionRole: this.executionRoles[f],
        taskRole: this.taskRoles[f],
      });

    const secretOf = (k: SecretKey) => ecs.Secret.fromSecretsManager(data.secrets[k]);

    const addContainer = (
      f: Family,
      opts: {
        environment?: Record<string, string>;
        secrets?: Record<string, ecs.Secret>;
        entryPoint?: readonly string[];
        command?: readonly string[];
        readonlyRootFilesystem?: boolean;
        logGroup: logs.ILogGroup;
        port?: boolean;
        image?: ecs.ContainerImage;
      },
    ) => {
      const td = this.taskDefs[f];
      const readonlyRootFilesystem = opts.readonlyRootFilesystem ?? true;
      const c = td.addContainer(f, {
        containerName: f,
        image: opts.image ?? jobsImage,
        user: CONTAINER_USER,
        essential: true,
        entryPoint: opts.entryPoint ? [...opts.entryPoint] : undefined,
        command: opts.command ? [...opts.command] : undefined,
        environment: opts.environment,
        secrets: opts.secrets,
        readonlyRootFilesystem,
        stopTimeout: cdk.Duration.seconds(30),
        logging: ecs.LogDrivers.awsLogs({ logGroup: opts.logGroup, streamPrefix: f }),
        linuxParameters: new ecs.LinuxParameters(this, `${f}Linux`, { initProcessEnabled: true }),
        portMappings: opts.port ? [{ containerPort: APP_PORT, name: 'http' }] : undefined,
      });
      if (readonlyRootFilesystem) {
        // 読み取り専用のルートファイルシステムでも、一時ファイルは /tmp に書ける
        td.addVolume({ name: `${f}-tmp` });
        c.addMountPoints({ containerPath: '/tmp', sourceVolume: `${f}-tmp`, readOnly: false });
      }
      return c;
    };

    // app（ブルー/グリーンのサービス）。BUILD_ID は必須（ADR-006、API 編 2.4）。秘密ではないので環境変数。
    this.taskDefs.app = mkTaskDef('app', cfg.cpu, cfg.memoryMiB);
    addContainer('app', {
      logGroup: this.appLogGroup,
      port: true,
      image: appImage,
      entryPoint: JOBS.app.entryPoint,
      command: JOBS.app.command,
      environment: {
        NODE_ENV: 'production',
        PORT: String(APP_PORT),
        HOST: '0.0.0.0',
        LOG_LEVEL: 'info',
        TRUST_PROXY_HOPS: '1', // ALB の1段（SEC-004）
        BUILD_ID: cfg.appBuildId,
        // 画面（apps/web の dist）は API が配信する（RV6-004）。dist が無いと起動時に止まる
        WEB_DIST_DIR,
        // RDS の CA の束（RV6-010）。pg の接続（sslmode=verify-full）の検証に使う
        NODE_EXTRA_CA_CERTS: RDS_CA_BUNDLE,
        AUDIT_LOG_IP: 'true', // C-08 の暫定（記録する）。発注者の回答で変更
        MAINTENANCE_MODE: 'false',
        // Q-06（C-09）：stg・本番から許可と決定済み（ADR-003）。本番は明示が必須（config.ts）
        PWNED_PASSWORDS_ENABLED: 'true',
        PWNED_PASSWORDS_URL: 'https://api.pwnedpasswords.com/range/',
        TOTP_ENCRYPTION_KEY_ID: String(cfg.totpEncryptionKeyId), // 鍵の更新で鍵 ID を足すとき（RV6-013 c）
      },
      secrets: {
        DATABASE_URL: secretOf('appDatabaseUrl'),
        LOGIN_KEY_HMAC_KEY: secretOf('loginKeyHmacKey'),
        ENROLL_CODE_HMAC_KEY: secretOf('enrollCodeHmacKey'),
        TOTP_ENCRYPTION_KEYS: secretOf('totpEncryptionKeys'),
      },
    });

    // migrate：app_owner のシークレットだけ。entryPoint・command・実行ロール・ダイジェストは CDK だけが決める（SEC-030）
    this.taskDefs.migrate = mkTaskDef('migrate', 512, 1024);
    addContainer('migrate', {
      logGroup: this.jobsLogGroup,
      entryPoint: JOBS.migrate.entryPoint,
      command: JOBS.migrate.command,
      environment: { NODE_ENV: 'production' },
      secrets: { MIGRATION_DATABASE_URL: secretOf('ownerDatabaseUrl') },
    });

    // smoke：秘密なし。ALB のテスト用リスナー（8443）へ HTTPS
    this.taskDefs.smoke = mkTaskDef('smoke', 256, 512);

    // ops：秘密なし・DB への接続権限なし。ECS Exec の入れ物。Exec が書き込みを要するためルートは読み取り専用にできない
    this.taskDefs.ops = mkTaskDef('ops', 512, 1024);
    addContainer('ops', {
      logGroup: this.jobsLogGroup,
      entryPoint: JOBS.ops.entryPoint,
      command: JOBS.ops.command,
      environment: {
        NODE_ENV: 'production',
        NODE_EXTRA_CA_CERTS: RDS_CA_BUNDLE,
        // パスワードなしの接続先。パスワードは運用担当者が自分の資格情報で作る IAM 認証のトークン（PGPASSWORD。SEC-024）。
        // bootstrap-admin は app_bootstrap のユーザーに差し替える（運用手順書）
        OPS_DATABASE_URL: `postgresql://app_ops@${data.db.dbInstanceEndpointAddress}:${data.db.dbInstanceEndpointPort}/koutei?sslmode=verify-full`,
      },
      readonlyRootFilesystem: false,
    });

    // backup：app_backup のシークレットだけ
    this.taskDefs.backup = mkTaskDef('backup', 512, 1024);
    addContainer('backup', {
      logGroup: this.jobsLogGroup,
      entryPoint: JOBS.backup.entryPoint,
      command: JOBS.backup.command,
      environment: {
        NODE_ENV: 'production',
        BACKUP_S3_BUCKET: n.logicalBackupBucket,
        BACKUP_S3_REGION: cfg.backupRegion,
      },
      secrets: { BACKUP_DATABASE_URL: secretOf('backupDatabaseUrl') },
    });

    // purge：app_user のシークレット（関数の EXECUTE だけ使う）
    this.taskDefs.purge = mkTaskDef('purge', 256, 512);
    addContainer('purge', {
      logGroup: this.jobsLogGroup,
      entryPoint: JOBS.purge.entryPoint,
      command: JOBS.purge.command,
      environment: { NODE_ENV: 'production', NODE_EXTRA_CA_CERTS: RDS_CA_BUNDLE },
      secrets: { DATABASE_URL: secretOf('appDatabaseUrl') },
    });
    // 上の smoke（addContainer は共通の環境変数を要するので、ここで追加する）
    addContainer('smoke', {
      logGroup: this.jobsLogGroup,
      entryPoint: JOBS.smoke.entryPoint,
      command: JOBS.smoke.command,
      environment: {
        NODE_ENV: 'production',
        // 独自ドメインの名前で ALB のテスト用リスナー（8443）へ。接続元は NAT の固定 IP（セキュリティグループで許可）
        SMOKE_BASE_URL: `https://${cfg.domainName}:${TEST_LISTENER_PORT}`,
        BUILD_ID: cfg.jobsBuildId, // 期待するビルド ID（新しい版。RV7-010）
      },
    });

    // restore：復元の作業の入れ物（タスクロールは復元用ロール。ECS Exec で入る。常時は起動しない。RV6-009）
    this.taskDefs.restore = mkTaskDef('restore', 512, 1024);
    addContainer('restore', {
      logGroup: this.jobsLogGroup,
      entryPoint: JOBS.restore.entryPoint,
      command: JOBS.restore.command,
      environment: { NODE_ENV: 'production' },
      readonlyRootFilesystem: false,
    });

    // ---- ALB ----
    this.accessLogBucket = new s3.Bucket(this, 'AlbAccessLogs', {
      bucketName: n.albLogBucket,
      encryption: s3.BucketEncryption.S3_MANAGED, // ALB のログは SSE-KMS 非対応
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      lifecycleRules: [{ id: 'expire-1y', expiration: cdk.Duration.days(365) }],
      removalPolicy: removal,
      autoDeleteObjects: !cfg.isProd,
    });
    // 接続元 IP を含むため、読めるのは ProdAudit だけ（ADR-010 5.）
    this.accessLogBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyReadExceptProdAudit',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [this.accessLogBucket.arnForObjects('*')],
        conditions: {
          ArnNotLike: {
            'aws:PrincipalArn': ssoRoleArnPattern(cfg.account, cfg.ssoRegion, 'ProdAudit'),
          },
        },
      }),
    );

    this.alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      loadBalancerName: `${cfg.prefix}-alb`,
      vpc: network.vpc,
      internetFacing: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroup: network.albSg,
      dropInvalidHeaderFields: true, // SEC-034
      desyncMitigationMode: elbv2.DesyncMitigationMode.STRICTEST, // SEC-034
      deletionProtection: cfg.deletionProtection,
      http2Enabled: true,
    });
    this.alb.logAccessLogs(this.accessLogBucket, 'alb');

    const healthCheck: elbv2.HealthCheck = {
      path: '/healthz',
      healthyHttpCodes: '200',
      interval: cdk.Duration.seconds(15),
      timeout: cdk.Duration.seconds(5),
      healthyThresholdCount: 2,
      unhealthyThresholdCount: 3,
    };
    const mkTg = (tgId: string) =>
      new elbv2.ApplicationTargetGroup(this, tgId, {
        vpc: network.vpc,
        port: APP_PORT,
        protocol: elbv2.ApplicationProtocol.HTTP,
        targetType: elbv2.TargetType.IP,
        healthCheck,
        deregistrationDelay: cdk.Duration.seconds(30),
      });
    this.blueTargetGroup = mkTg('BlueTg');
    this.greenTargetGroup = mkTg('GreenTg');

    // 80：HTTPS への 301 だけ
    this.alb.addListener('Http', {
      port: 80,
      protocol: elbv2.ApplicationProtocol.HTTP,
      open: false,
      defaultAction: elbv2.ListenerAction.redirect({
        protocol: 'HTTPS',
        port: '443',
        permanent: true,
      }),
    });

    const certificate = elbv2.ListenerCertificate.fromArn(cfg.certificateArn);
    // 443：独自ドメインのときだけアプリへ。それ以外のホスト名（*.elb.amazonaws.com）は独自ドメインへ 301（ADR-010 1.）
    const https = this.alb.addListener('Https', {
      port: 443,
      protocol: elbv2.ApplicationProtocol.HTTPS,
      certificates: [certificate],
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS, // TLS 1.2 以上
      open: false,
      defaultAction: elbv2.ListenerAction.redirect({
        protocol: 'HTTPS',
        host: cfg.domainName,
        port: '443',
        path: '/#{path}',
        query: '#{query}',
        permanent: true,
      }),
    });
    const weighted = elbv2.ListenerAction.weightedForward([
      { targetGroup: this.blueTargetGroup, weight: 100 },
      { targetGroup: this.greenTargetGroup, weight: 0 },
    ]);
    const prodRule = new elbv2.ApplicationListenerRule(this, 'ProdRule', {
      listener: https,
      priority: 10,
      conditions: [elbv2.ListenerCondition.hostHeaders([cfg.domainName])],
      action: weighted,
    });

    // 8443：ブルー/グリーンのテスト用リスナー。セキュリティグループで NAT の固定 IP などだけに制限
    const testListener = this.alb.addListener('TestHttps', {
      port: TEST_LISTENER_PORT,
      protocol: elbv2.ApplicationProtocol.HTTPS,
      certificates: [certificate],
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
      open: false,
      defaultAction: elbv2.ListenerAction.fixedResponse(404, {
        contentType: 'text/plain',
        messageBody: 'not found',
      }),
    });
    this.testListenerRule = new elbv2.ApplicationListenerRule(this, 'TestRule', {
      listener: testListener,
      priority: 10,
      conditions: [elbv2.ListenerCondition.pathPatterns(['/*'])],
      action: elbv2.ListenerAction.weightedForward([
        { targetGroup: this.blueTargetGroup, weight: 100 },
        { targetGroup: this.greenTargetGroup, weight: 0 },
      ]),
    });

    // ---- サービス（ECS のブルー/グリーン。ECS Exec は無効。SEC-029） ----
    this.service = new ecs.FargateService(this, 'Service', {
      serviceName: n.serviceName,
      cluster: this.cluster,
      taskDefinition: this.taskDefs.app,
      desiredCount: cfg.desiredCount,
      securityGroups: [network.taskSgs.app],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
      enableExecuteCommand: false,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: cdk.Duration.seconds(60),
      availabilityZoneRebalancing: ecs.AvailabilityZoneRebalancing.ENABLED,
      deploymentStrategy: ecs.DeploymentStrategy.BLUE_GREEN,
      bakeTime: cdk.Duration.minutes(cfg.bakeTimeMinutes),
    });
    // ブルー/グリーンでは、新しい版を ALB のテスト用リスナーで確認してから切り替える（ADR-006）。
    // ローリング用のサーキットブレーカーは使わない（戻しは旧版（ブルー）への切り戻し）。
    cdk.Annotations.of(this.service).acknowledgeWarning(
      '@aws-cdk/aws-ecs:shouldUseCircuitBreaker',
      'blue/green deployment: rollback is done by shifting traffic back to the previous revision (ADR-006)',
    );
    const target = this.service.loadBalancerTarget({
      containerName: 'app',
      containerPort: APP_PORT,
      protocol: ecs.Protocol.TCP,
      alternateTarget: new ecs.AlternateTarget('AlternateTarget', {
        alternateTargetGroup: this.greenTargetGroup,
        productionListener: ecs.ListenerRuleConfiguration.applicationListenerRule(prodRule),
        testListener: ecs.ListenerRuleConfiguration.applicationListenerRule(this.testListenerRule),
      }),
    });
    target.attachToApplicationTargetGroup(this.blueTargetGroup);

    // ---- DNS（ホストゾーンの指定があるときだけ。Route 53 の参照は synth で AWS に接続しない形式） ----
    if (cfg.hostedZoneId !== undefined && cfg.hostedZoneName !== undefined) {
      const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
        hostedZoneId: cfg.hostedZoneId,
        zoneName: cfg.hostedZoneName,
      });
      new route53.ARecord(this, 'Alias', {
        zone,
        recordName: cfg.domainName,
        target: route53.RecordTarget.fromAlias(new route53Targets.LoadBalancerTarget(this.alb)),
      });
    }

    if (cfg.wafEnabled) this.addWaf(cfg);
    this.schedulerDlq = this.addSchedules(cfg, network);
    this.migrateStateMachine = this.addJobStateMachine('migrate', cfg, network, 30);
    this.smokeStateMachine = this.addJobStateMachine('smoke', cfg, network, 10);

    // 出力：リリースのワークフローが使う（SEC-037：RunTask は CDK が登録した版の ARN を指定する）
    new cdk.CfnOutput(this, 'ClusterName', { value: this.cluster.clusterName });
    new cdk.CfnOutput(this, 'ServiceName', { value: this.service.serviceName });
    // リリースのワークフローは、この2つのステートマシンの StartExecution だけを使う（SEC-106。RunTask・PassRole は持たない）
    new cdk.CfnOutput(this, 'MigrateStateMachineArn', {
      value: this.migrateStateMachine.stateMachineArn,
    });
    new cdk.CfnOutput(this, 'SmokeStateMachineArn', {
      value: this.smokeStateMachine.stateMachineArn,
    });
    new cdk.CfnOutput(this, 'MigrateTaskDefinitionArn', {
      value: this.taskDefs.migrate.taskDefinitionArn,
    });
    new cdk.CfnOutput(this, 'SmokeTaskDefinitionArn', {
      value: this.taskDefs.smoke.taskDefinitionArn,
    });
    // 復元用ロールの RunTask・Exec の資源（版の ARN。SEC-126）。手順の起動例にも使う
    new cdk.CfnOutput(this, 'RestoreTaskDefinitionArn', {
      value: this.taskDefs.restore.taskDefinitionArn,
    });
    new cdk.CfnOutput(this, 'OpsTaskDefinitionArn', { value: this.taskDefs.ops.taskDefinitionArn });
    new cdk.CfnOutput(this, 'AlbDnsName', { value: this.alb.loadBalancerDnsName });
    new cdk.CfnOutput(this, 'TaskSubnetIds', {
      value: network.vpc
        .selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS })
        .subnetIds.join(','),
    });
    // 「稼働中の版」を次の cdk deploy へ機械的に引き継ぐための出力（RV6-001。手入力しない）
    new cdk.CfnOutput(this, 'AppImageDigest', { value: cfg.appImageDigest });
    new cdk.CfnOutput(this, 'JobsImageDigest', { value: cfg.jobsImageDigest });
    new cdk.CfnOutput(this, 'AppBuildId', { value: cfg.appBuildId });
    new cdk.CfnOutput(this, 'JobsBuildId', { value: cfg.jobsBuildId });
    // 復元用ロールの rds-db:connect を本番 DB だけに限る（SEC-119）ための DbiResourceId は DataStack の出力
  }

  /**
   * migrate・smoke の起動を任されるステートマシン（SEC-106・110、RV6-002。ADR-010 追記案 F）。
   * 状態は ecs:runTask.sync の1つだけ。クラスター・タスク定義の **版の ARN**（この cdk deploy が登録した版）・Fargate・
   * サブネット・セキュリティグループ（公開 IP なし）は定義の中に固定し、Overrides は書かない。実行の入力（$）は参照しない。
   * ステートマシンのロールだけが RunTask（版の ARN）と、そのファミリーのロールの PassRole を持つ。
   */
  private addJobStateMachine(
    family: 'migrate' | 'smoke',
    cfg: EnvConfig,
    network: NetworkStack,
    timeoutMinutes: number,
  ): sfn.StateMachine {
    const n = names(cfg);
    const smName = family === 'migrate' ? n.migrateStateMachineName : n.smokeStateMachineName;
    const role = new iam.Role(this, `${family}StateMachineRole`, {
      roleName: n.roleName(`${family}-sfn`),
      assumedBy: new iam.ServicePrincipal('states.amazonaws.com', {
        // 引き受けられるのは、このステートマシンだけ（SEC-129。confused deputy の対策）
        conditions: {
          StringEquals: { 'aws:SourceAccount': cfg.account },
          ArnLike: {
            'aws:SourceArn': `arn:aws:states:${cfg.region}:${cfg.account}:stateMachine:${smName}`,
          },
        },
      }),
      description: `State machine role: starts the ${family} task definition version registered by this deployment, nothing else`,
    });
    this.stateMachineRoles[family] = role;

    // タスク定義は **版の ARN**（この cdk deploy が登録した版。リビジョン付き）を定義に固定する。
    // EcsRunTask は「ファミリー名だけ」（＝最新の有効な版）を指定し、権限も family:* になるため使わない（SEC-110）。
    const td = this.taskDefs[family];
    const subnetIds = this.cluster.vpc.selectSubnets({
      subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
    }).subnetIds;
    const run = new sfn.CustomState(this, `Run-${family}`, {
      stateJson: {
        Type: 'Task',
        Resource: `arn:${cdk.Aws.PARTITION}:states:::ecs:runTask.sync`,
        // 実行の入力（$）は参照しない。結果も捨てる。Overrides は書かない
        InputPath: null,
        ResultPath: null,
        Parameters: {
          Cluster: this.cluster.clusterArn,
          TaskDefinition: td.taskDefinitionArn,
          LaunchType: 'FARGATE',
          PlatformVersion: 'LATEST',
          EnableExecuteCommand: false, // Exec は ops だけ（SEC-029）
          NetworkConfiguration: {
            AwsvpcConfiguration: {
              Subnets: subnetIds,
              SecurityGroups: [network.taskSgs[family].securityGroupId],
              AssignPublicIp: 'DISABLED',
            },
          },
        },
        End: true,
      },
    });
    // ステートマシンのロールの権限：この版の RunTask と、そのファミリーのロールの PassRole だけ
    const taskArns = `arn:aws:ecs:${cfg.region}:${cfg.account}:task/${n.clusterName}/*`;
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'RunThisTaskDefinitionRevisionOnly',
        actions: ['ecs:RunTask'],
        resources: [td.taskDefinitionArn],
        conditions: { ArnEquals: { 'ecs:cluster': this.cluster.clusterArn } },
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PassThisFamilyRolesOnly',
        actions: ['iam:PassRole'],
        resources: [this.executionRoles[family].roleArn, this.taskRoles[family].roleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'WatchAndStopTheTaskOfThisCluster',
        actions: ['ecs:DescribeTasks', 'ecs:StopTask'],
        resources: [taskArns],
        conditions: { ArnEquals: { 'ecs:cluster': this.cluster.clusterArn } },
      }),
    );
    // .sync が使う、AWS 管理のルール（タスクの終了を待つ）だけ
    role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'WaitForTaskStopRuleOnly',
        actions: ['events:PutTargets', 'events:PutRule', 'events:DescribeRule'],
        resources: [
          `arn:${cdk.Aws.PARTITION}:events:${cfg.region}:${cfg.account}:rule/StepFunctionsGetEventsForECSTaskRule`,
        ],
      }),
    );
    const logGroup = new logs.LogGroup(this, `${family}StateMachineLogs`, {
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: cfg.isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
    });
    return new sfn.StateMachine(this, `${family}StateMachine`, {
      stateMachineName: smName,
      stateMachineType: sfn.StateMachineType.STANDARD,
      definitionBody: sfn.DefinitionBody.fromChainable(run),
      role,
      timeout: cdk.Duration.minutes(timeoutMinutes),
      logs: { destination: logGroup, level: sfn.LogLevel.ALL, includeExecutionData: false },
      tracingEnabled: false,
    });
  }

  /** 定期処理：23:30 論理バックアップ・02:00 保持期間の削除・毎時の期限切れデータの削除（日本時間）。 */
  private addSchedules(cfg: EnvConfig, network: NetworkStack): sqs.Queue {
    const n = names(cfg);
    // RunTask に失敗した（起動できなかった）呼び出しの送り先。メッセージが1件でもあればアラーム（RV6-003）
    const dlq = new sqs.Queue(this, 'SchedulerDlq', {
      queueName: `${cfg.prefix}-scheduler-dlq`,
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const role = new iam.Role(this, 'SchedulerRole', {
      roleName: n.roleName('scheduler'),
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': cfg.account } },
      }),
    });
    const jobs: Family[] = ['backup', 'purge'];
    for (const f of jobs) {
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['ecs:RunTask'],
          resources: [this.taskDefs[f].taskDefinitionArn],
          conditions: { ArnEquals: { 'ecs:cluster': this.cluster.clusterArn } },
        }),
      );
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['iam:PassRole'],
          resources: [this.executionRoles[f].roleArn, this.taskRoles[f].roleArn],
          conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
        }),
      );
    }

    role.addToPolicy(
      new iam.PolicyStatement({ actions: ['sqs:SendMessage'], resources: [dlq.queueArn] }),
    );

    const subnets = this.cluster.vpc.selectSubnets({
      subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
    });
    const mk = (
      id: string,
      f: Family,
      expression: string,
      description: string,
      commandOverride?: string[],
    ) => {
      new scheduler.CfnSchedule(this, id, {
        name: `${cfg.prefix}-${id.toLowerCase()}`,
        description,
        scheduleExpression: expression,
        scheduleExpressionTimezone: 'Asia/Tokyo',
        flexibleTimeWindow: { mode: 'OFF' },
        state: 'ENABLED',
        target: {
          arn: this.cluster.clusterArn,
          roleArn: role.roleArn,
          retryPolicy: { maximumRetryAttempts: 0 }, // 二重実行を避ける。失敗は DLQ・アラームで通知（ADR-007）
          deadLetterConfig: { arn: dlq.queueArn },
          ...(commandOverride
            ? {
                input: JSON.stringify({
                  containerOverrides: [{ name: f, command: commandOverride }],
                }),
              }
            : {}),
          ecsParameters: {
            taskDefinitionArn: this.taskDefs[f].taskDefinitionArn,
            launchType: 'FARGATE',
            platformVersion: 'LATEST',
            enableExecuteCommand: false, // ops 以外は Exec 無効（SEC-029）
            networkConfiguration: {
              awsvpcConfiguration: {
                subnets: subnets.subnetIds,
                securityGroups: [network.taskSgs[f as 'backup' | 'purge'].securityGroupId],
                assignPublicIp: 'DISABLED',
              },
            },
          },
        },
      });
    };
    mk('NightlyBackup', 'backup', 'cron(30 23 * * ? *)', '夜間の論理バックアップ（23:30）');
    mk('RetentionPurge', 'purge', 'cron(0 2 * * ? *)', '保持期間を過ぎたデータの削除（02:00）');
    mk(
      'HourlyPurge',
      'purge',
      'cron(5 * * * ? *)',
      '期限切れのセッション・取り込みデータの削除（毎時）',
      PURGE_HOURLY_COMMAND,
    );
    return dlq;
  }

  /** SEC-034（任意の追加。費用と合わせて判断待ち。既定はオフ）：AWS WAF（マネージドルール＋ログインの回数制限）。 */
  private addWaf(cfg: EnvConfig): void {
    const acl = new wafv2.CfnWebACL(this, 'WebAcl', {
      name: `${cfg.prefix}-web-acl`,
      scope: 'REGIONAL',
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: `${cfg.prefix}-web-acl`,
        sampledRequestsEnabled: true,
      },
      rules: [
        {
          name: 'AWSManagedRulesCommonRuleSet',
          priority: 10,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: { vendorName: 'AWS', name: 'AWSManagedRulesCommonRuleSet' },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'common',
            sampledRequestsEnabled: true,
          },
        },
        {
          name: 'LoginRateLimit',
          priority: 20,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 100, // 5分あたり。値は性能・利用実態で見直す（SEC-062）
              aggregateKeyType: 'IP',
              scopeDownStatement: {
                byteMatchStatement: {
                  searchString: '/login', // 実際のログイン API のパスはインクリメント7で確定
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: 'CONTAINS',
                  textTransformations: [{ priority: 0, type: 'LOWERCASE' }],
                },
              },
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'login-rate',
            sampledRequestsEnabled: true,
          },
        },
      ],
    });
    new wafv2.CfnWebACLAssociation(this, 'WebAclAssoc', {
      resourceArn: this.alb.loadBalancerArn,
      webAclArn: acl.attrArn,
    });
  }
}
