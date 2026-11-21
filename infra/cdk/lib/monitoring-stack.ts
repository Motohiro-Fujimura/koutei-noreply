import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as guardduty from 'aws-cdk-lib/aws-guardduty';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logDestinations from 'aws-cdk-lib/aws-logs-destinations';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as synthetics from 'aws-cdk-lib/aws-synthetics';
import type { Construct } from 'constructs';
import { names, type EnvConfig } from './config.js';
import type { AppStack } from './app-stack.js';
import type { DataStack } from './data-stack.js';
import type { NetworkStack } from './network-stack.js';

export interface MonitoringStackProps extends cdk.StackProps {
  cfg: EnvConfig;
  network: NetworkStack;
  data: DataStack;
  app: AppStack;
  /** アプリのスタックの名前（検知の Lambda が CloudFormation の資源から「正規の版」を調べる）。 */
  appStackName: string;
}

/** 通知の本文は定型の文だけ（登録コード・パスワード・セッション ID・利用者の入力値を入れない。SEC-027）。 */
// admin_event の通知は、状態が「正常→アラーム」に変わったときの1回（短い間に続いた操作は、まとめて1回の通知）。
// 受け入れた制約（RV6-011。PMO の決定）で、README・運用手順書にも書く。個々の操作はダッシュボード・監査ログで確認する。
export const ADMIN_EVENT_ALARM_DESCRIPTION =
  '管理者に関わる操作がありました。ダッシュボードで確認してください（続けて起きた操作は、まとめて1回の通知です）。';

/**
 * セキュリティ事象のアラーム（SEC-001・005・006・055・062、ADR-007・011）。事象名は apps/api の SECURITY_LOG_EVENTS（変えない）。
 * しきい値は **暫定**（試行運用で見直す。判断待ち）。通知の説明は定型の文だけ（SEC-027）。
 */
export const SECURITY_ALARMS: ReadonlyArray<{
  event: string;
  alarmId: string;
  threshold: number;
  period: cdk.Duration;
  toAdmins: boolean;
  description: string;
}> = [
  {
    event: 'admin_event',
    alarmId: 'admin-event',
    threshold: 1,
    period: cdk.Duration.minutes(1),
    toAdmins: true,
    description: ADMIN_EVENT_ALARM_DESCRIPTION,
  },
  {
    event: 'admin_account_locked',
    alarmId: 'sec-admin-account-locked',
    threshold: 1,
    period: cdk.Duration.minutes(1),
    toAdmins: true,
    description: '管理者のアカウントがロックされました。ダッシュボードで確認してください。',
  },
  {
    event: 'account_locked',
    alarmId: 'sec-account-locked',
    threshold: 3,
    period: cdk.Duration.minutes(5),
    toAdmins: false,
    description: 'アカウントのロックが短時間に続けて発生しました。',
  },
  {
    event: 'locked_attempt',
    alarmId: 'sec-locked-attempt',
    threshold: 20,
    period: cdk.Duration.minutes(5),
    toAdmins: false,
    description: 'ロック中のログイン ID への試行が短時間に多く発生しました。',
  },
  {
    event: 'mfa_failure',
    alarmId: 'sec-mfa-failure',
    threshold: 5,
    period: cdk.Duration.minutes(5),
    toAdmins: false,
    description: '第一段階の認証を通ったあと、第二要素だけを誤る試行が続いています。',
  },
  {
    event: 'reauth_failure',
    alarmId: 'sec-reauth-failure',
    threshold: 5,
    period: cdk.Duration.minutes(5),
    toAdmins: false,
    description: '再認証の失敗が短時間に続いています。',
  },
  {
    event: 'csv_export_threshold',
    alarmId: 'sec-csv-export-threshold',
    threshold: 1,
    period: cdk.Duration.minutes(5),
    toAdmins: true,
    description: 'CSV の出力が1日のしきい値に達しました。',
  },
  {
    event: 'rate_limited',
    alarmId: 'sec-rate-limited',
    threshold: 20,
    period: cdk.Duration.minutes(5),
    toAdmins: false,
    description: '回数制限（429）が短時間に多く発生しました。',
  },
  {
    event: 'service_busy',
    alarmId: 'sec-service-busy',
    threshold: 5,
    period: cdk.Duration.minutes(5),
    toAdmins: false,
    description: '同時実行の上限で断った要求が続いています（性能・負荷の確認）。',
  },
  {
    event: 'pwned_check_failed',
    alarmId: 'sec-pwned-check-failed',
    threshold: 10,
    period: cdk.Duration.minutes(5),
    toAdmins: false,
    description: '漏えいパスワードの照会の失敗が続いています（NAT・外向きの通信の確認）。',
  },
  {
    // 本番で CSP が「報告だけ」のまま動いている（戻し忘れ。RV7-012・SEC-122）。起動時に1回出る
    event: 'csp_report_only',
    alarmId: 'sec-csp-report-only',
    threshold: 1,
    period: cdk.Duration.minutes(5),
    toAdmins: false,
    description:
      'コンテンツセキュリティポリシーが「報告だけ」のモードで動いています（本番では強制のモードに戻してください）。',
  },
];

/** 外形監視（ログイン画面）のコード。応答コード・表示の文字・応答時間・証明書の期限を確かめる（ADR-007）。 */
const CANARY_CODE = `
const synthetics = require('Synthetics');
const https = require('https');

const certDaysLeft = (host) =>
  new Promise((resolve, reject) => {
    const req = https.request({ host, port: 443, method: 'HEAD', path: '/' }, (res) => {
      const cert = res.socket.getPeerCertificate();
      res.resume();
      resolve(Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86400000));
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    req.end();
  });

exports.handler = async () => {
  const url = process.env.TARGET_URL;
  const expected = process.env.EXPECT_TEXT;
  const minDays = Number(process.env.MIN_CERT_DAYS || 14);
  const page = await synthetics.getPage();
  const started = Date.now();
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (!response || response.status() !== 200) {
    throw new Error('unexpected status: ' + (response ? response.status() : 'none'));
  }
  await page.waitForFunction((t) => document.body && document.body.innerText.includes(t), { timeout: 15000 }, expected);
  if (Date.now() - started > 10000) throw new Error('slow response');
  const days = await certDaysLeft(new URL(url).hostname);
  if (days < minDays) throw new Error('certificate expires in ' + days + ' days');
};
`;

/**
 * 監視・通知・検知（ADR-007・010、SEC-001・006・027・029・034・035・036・037）。
 * SNS（運用通知・管理者のお知らせ）、アラーム、外形監視、メトリクスフィルター、EventBridge の検知、
 * GuardDuty、migrate・smoke のタスク定義の検知（Lambda）。
 */
export class MonitoringStack extends cdk.Stack {
  readonly opsTopic: sns.Topic;
  readonly adminTopic: sns.Topic;
  readonly snsKey: kms.Key;
  readonly canary: synthetics.Canary;
  readonly guardFunction: lambda.Function;
  readonly alarms: cloudwatch.Alarm[] = [];

  constructor(scope: Construct, id: string, props: MonitoringStackProps) {
    super(scope, id, props);
    const { cfg, network, data, app, appStackName } = props;
    const n = names(cfg);
    const removal = cfg.isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY;

    // ---- SNS（鍵付き。宛先は CI が Parameter Store から読んでコンテキストで渡す。リポジトリには置かない） ----
    this.snsKey = new kms.Key(this, 'SnsKey', {
      alias: `alias/${cfg.prefix}-sns`,
      description: '通知（SNS）の暗号化。CloudWatch・EventBridge が発行できる',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    for (const svc of ['cloudwatch.amazonaws.com', 'events.amazonaws.com']) {
      this.snsKey.addToResourcePolicy(
        new iam.PolicyStatement({
          principals: [new iam.ServicePrincipal(svc)],
          actions: ['kms:GenerateDataKey*', 'kms:Decrypt'],
          resources: ['*'],
          conditions: { StringEquals: { 'aws:SourceAccount': cfg.account } },
        }),
      );
    }
    this.opsTopic = new sns.Topic(this, 'OpsTopic', {
      topicName: `${cfg.prefix}-ops-alerts`,
      displayName: `${cfg.prefix} 運用通知`,
      masterKey: this.snsKey,
      enforceSSL: true,
    });
    this.adminTopic = new sns.Topic(this, 'AdminTopic', {
      topicName: `${cfg.prefix}-admin-events`,
      displayName: `${cfg.prefix} 管理者のお知らせ`,
      masterKey: this.snsKey,
      enforceSSL: true,
    });
    for (const email of cfg.opsEmails) {
      this.opsTopic.addSubscription(new subscriptions.EmailSubscription(email));
    }
    // 管理者のお知らせ：全管理者と運用担当者（ADR-007）
    for (const email of new Set([...cfg.adminEmails, ...cfg.opsEmails])) {
      this.adminTopic.addSubscription(new subscriptions.EmailSubscription(email));
    }

    const toOps = new cwActions.SnsAction(this.opsTopic);
    const toAdmin = new cwActions.SnsAction(this.adminTopic);
    const mkAlarm = (
      alarmId: string,
      metric: cloudwatch.IMetric,
      o: {
        threshold: number;
        comparison: cloudwatch.ComparisonOperator;
        periods: number;
        datapoints?: number;
        description: string;
        missing?: cloudwatch.TreatMissingData;
        action?: cwActions.SnsAction;
      },
    ) => {
      const a = new cloudwatch.Alarm(this, alarmId, {
        alarmName: `${cfg.prefix}-${alarmId}`,
        alarmDescription: o.description,
        metric,
        threshold: o.threshold,
        comparisonOperator: o.comparison,
        evaluationPeriods: o.periods,
        datapointsToAlarm: o.datapoints ?? o.periods,
        treatMissingData: o.missing ?? cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      a.addAlarmAction(o.action ?? toOps);
      this.alarms.push(a);
      return a;
    };
    // 「しきい値以上」（GreaterThanOrEqualToThreshold）。名前もそのとおりにする（RV6-013 a）
    const GTE = cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD;
    const LT = cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD;
    const five = cdk.Duration.minutes(5);

    // ---- 外形監視（ログイン画面。2分ごと、2回続けて失敗したら通知。NFR-024） ----
    const canaryBucket = new s3.Bucket(this, 'CanaryArtifacts', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ id: 'expire-1y', expiration: cdk.Duration.days(365) }], // 稼働率の集計用（1年）
      removalPolicy: removal,
      autoDeleteObjects: !cfg.isProd,
    });
    this.canary = new synthetics.Canary(this, 'LoginCanary', {
      canaryName: `${cfg.prefix}-login`,
      schedule: synthetics.Schedule.rate(cdk.Duration.minutes(cfg.canaryIntervalMinutes)),
      runtime: synthetics.Runtime.SYNTHETICS_NODEJS_PUPPETEER_13_0,
      test: synthetics.Test.custom({
        code: synthetics.Code.fromInline(CANARY_CODE),
        handler: 'index.handler',
      }),
      environmentVariables: {
        TARGET_URL: `https://${cfg.domainName}/`,
        EXPECT_TEXT: cfg.canaryExpectedText,
        MIN_CERT_DAYS: '14',
      },
      artifactsBucketLocation: { bucket: canaryBucket },
      successRetentionPeriod: cdk.Duration.days(31),
      failureRetentionPeriod: cdk.Duration.days(31),
    });
    mkAlarm(
      'login-down',
      this.canary.metricSuccessPercent({
        period: cdk.Duration.minutes(cfg.canaryIntervalMinutes),
        statistic: 'Average',
      }),
      {
        threshold: 100,
        comparison: LT,
        periods: 2,
        description: 'ログイン画面の外形監視が2回続けて失敗しました（停止の疑い）。',
        missing: cloudwatch.TreatMissingData.BREACHING,
      },
    );

    // ---- ALB・ECS ----
    mkAlarm(
      'alb-5xx',
      app.alb.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, {
        period: five,
        statistic: 'Sum',
      }),
      {
        threshold: 10,
        comparison: GTE,
        periods: 1,
        description: 'アプリの 5xx が5分で10件以上です。',
      },
    );
    mkAlarm(
      'alb-elb-5xx',
      app.alb.metrics.httpCodeElb(elbv2.HttpCodeElb.ELB_5XX_COUNT, {
        period: five,
        statistic: 'Sum',
      }),
      {
        threshold: 5,
        comparison: GTE,
        periods: 1,
        description: 'ALB 自身の 5xx が5分で5件以上です。',
      },
    );
    mkAlarm(
      'alb-latency-p95',
      app.alb.metrics.targetResponseTime({ period: five, statistic: 'p95' }),
      {
        threshold: 3,
        comparison: GTE,
        periods: 3,
        description: '応答時間（p95）が3秒以上の状態が15分続いています。',
      },
    );
    mkAlarm(
      'unhealthy-hosts',
      app.blueTargetGroup.metrics.unhealthyHostCount({
        period: cdk.Duration.minutes(1),
        statistic: 'Maximum',
      }),
      {
        threshold: 1,
        comparison: GTE,
        periods: 3,
        description: '正常性確認（/healthz）に失敗しているタスクがあります。',
      },
    );
    const runningTasks = new cloudwatch.Metric({
      namespace: 'ECS/ContainerInsights',
      metricName: 'RunningTaskCount',
      dimensionsMap: { ClusterName: n.clusterName, ServiceName: n.serviceName },
      statistic: 'Minimum',
      period: cdk.Duration.minutes(1),
    });
    // タスク数 0（最初のデプロイ・stg の停止中）のときは作らない（常に不足として鳴り続けるため）
    if (cfg.desiredCount > 0) {
      mkAlarm('ecs-tasks-short', runningTasks, {
        threshold: cfg.desiredCount,
        comparison: LT,
        periods: 3,
        description: '動いているタスクの数が、設定した数を下回っています。',
        missing: cloudwatch.TreatMissingData.BREACHING,
      });
    }
    mkAlarm('ecs-cpu', app.service.metricCpuUtilization({ period: five }), {
      threshold: 80,
      comparison: GTE,
      periods: 3,
      description: 'アプリの CPU 使用率が80%以上の状態が15分続いています。',
    });
    mkAlarm('ecs-memory', app.service.metricMemoryUtilization({ period: five }), {
      threshold: 85,
      comparison: GTE,
      periods: 3,
      description: 'アプリのメモリ使用率が85%以上の状態が15分続いています。',
    });

    // ---- RDS ----
    const rdsMetric = (metricName: string, statistic = 'Average') =>
      new cloudwatch.Metric({
        namespace: 'AWS/RDS',
        metricName,
        dimensionsMap: { DBInstanceIdentifier: n.dbIdentifier },
        statistic,
        period: five,
      });
    mkAlarm('rds-cpu', rdsMetric('CPUUtilization'), {
      threshold: 80,
      comparison: GTE,
      periods: 3,
      description: 'DB の CPU 使用率が80%以上の状態が15分続いています。',
    });
    mkAlarm('rds-cpu-credits', rdsMetric('CPUCreditBalance', 'Minimum'), {
      threshold: 30,
      comparison: LT,
      periods: 2,
      description:
        'DB の CPU クレジットの残りが少なくなっています（T4g。性能試験の結果で見直す）。',
    });
    mkAlarm('rds-freeable-memory', rdsMetric('FreeableMemory', 'Minimum'), {
      threshold: 128 * 1024 * 1024,
      comparison: LT,
      periods: 3,
      description: 'DB の空きメモリが128MiB を下回っています。',
    });
    mkAlarm('rds-connections', rdsMetric('DatabaseConnections', 'Maximum'), {
      threshold: 80,
      comparison: GTE,
      periods: 3,
      description: 'DB の接続数が80以上です。',
    });
    mkAlarm('rds-free-storage', rdsMetric('FreeStorageSpace', 'Minimum'), {
      threshold: 4 * 1024 * 1024 * 1024,
      comparison: LT,
      periods: 1,
      description: 'DB の空き容量が4GiB を下回っています。',
    });

    // ---- NAT ----
    for (const [i, natId] of network.natGatewayIds.entries()) {
      mkAlarm(
        `nat-${i + 1}-errors`,
        new cloudwatch.Metric({
          namespace: 'AWS/NATGateway',
          metricName: 'ErrorPortAllocation',
          dimensionsMap: { NatGatewayId: natId },
          statistic: 'Sum',
          period: five,
        }),
        {
          threshold: 1,
          comparison: GTE,
          periods: 1,
          description: 'NAT ゲートウェイでポートの割り当てエラーが出ています。',
        },
      );
    }

    // ---- メトリクスフィルター → アラーム → SNS（管理者のお知らせ SEC-001・セキュリティのアラート SEC-006） ----
    // アプリは警報の元になる事象を、構造化ログの `securityEvent` に出す（実装メモ B-125。名前は SECURITY_LOG_EVENTS で、
    // アラームの条件なので変えない）。メトリクスフィルターは件数だけを数え、ログの本文を通知に含めない（SEC-027）。
    for (const a of SECURITY_ALARMS) {
      const filter = new logs.MetricFilter(this, `SecurityEvent-${a.event}`, {
        logGroup: app.appLogGroup,
        metricNamespace: `${cfg.prefix}/Security`,
        metricName: a.event,
        filterPattern: logs.FilterPattern.stringValue('$.securityEvent', '=', a.event),
        metricValue: '1',
        defaultValue: 0,
      });
      mkAlarm(a.alarmId, filter.metric({ period: a.period, statistic: 'Sum' }), {
        threshold: a.threshold,
        comparison: GTE,
        periods: 1,
        description: a.description,
        action: a.toAdmins ? toAdmin : toOps,
      });
    }
    // app_ops・app_bootstrap の使用（DB の接続の記録。pgaudit のログ。SEC-006）
    const opsUse = new logs.MetricFilter(this, 'OpsDbRoleFilter', {
      logGroup: data.postgresLogGroup,
      metricNamespace: `${cfg.prefix}/Security`,
      metricName: 'OpsDbRoleUse',
      // 接続の記録（log_connections）の `user=app_ops` に一致させる（語の一致だけだと、他の行の同じ語で誤検知する。RV6-012）。
      // stg で、実際のログの行（接続・pgaudit）で一致することを確かめる
      filterPattern: logs.FilterPattern.anyTerm('user=app_ops', 'user=app_bootstrap'),
      metricValue: '1',
      defaultValue: 0,
    });
    mkAlarm(
      'ops-db-role-use',
      opsUse.metric({ period: cdk.Duration.minutes(1), statistic: 'Sum' }),
      {
        threshold: 1,
        comparison: GTE,
        periods: 1,
        description:
          '運用作業用の DB ロール（app_ops・app_bootstrap）が使われました。作業の記録と照合してください。',
        action: toAdmin,
      },
    );

    // ---- 監査ログの写し（SEC-012）：アプリの標準出力の `audit` 付きの行を、専用の鍵・1年のロググループへ写す ----
    // アプリのロールには書き込みの権限を持たせない。この Lambda のロールだけが書き込む（ADR-007：写しはアプリが変更できない）。
    const mirrorLogs = new logs.LogGroup(this, 'AuditMirrorLogs', {
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: removal,
    });
    // 写しに失敗した呼び出しの送り先（欠けた写しを追えるように。RV6-014 a）
    const mirrorDlq = new sqs.Queue(this, 'AuditMirrorDlq', {
      queueName: `${cfg.prefix}-audit-mirror-dlq`,
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const mirrorFn = new lambda.Function(this, 'AuditMirror', {
      functionName: `${cfg.prefix}-audit-mirror`,
      description: 'Copies audit lines from the app log group to the audit log group (SEC-012)',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(import.meta.dirname, '..', 'lambda', 'audit-mirror')),
      timeout: cdk.Duration.seconds(30),
      logGroup: mirrorLogs,
      deadLetterQueue: mirrorDlq,
      retryAttempts: 2,
      environment: { AUDIT_LOG_GROUP: n.auditLogGroup },
    });
    mirrorFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [data.auditLogGroup.logGroupArn, `${data.auditLogGroup.logGroupArn}:*`],
      }),
    );
    new logs.SubscriptionFilter(this, 'AuditMirrorSubscription', {
      logGroup: app.appLogGroup,
      destination: new logDestinations.LambdaDestination(mirrorFn),
      // audit.action は必ず文字列で入る（実装メモ B-126。mirrorAudit）。オブジェクトの存在そのものは JSON フィルターで直接数えられない
      filterPattern: logs.FilterPattern.stringValue('$.audit.action', '=', '*'),
    });
    mkAlarm('audit-mirror-errors', mirrorFn.metricErrors({ period: five, statistic: 'Sum' }), {
      threshold: 1,
      comparison: GTE,
      periods: 1,
      description: '監査ログの写しの Lambda がエラーになりました（写しが欠けている可能性）。',
    });

    mkAlarm(
      'audit-mirror-dlq',
      mirrorDlq.metricApproximateNumberOfMessagesVisible({ period: five, statistic: 'Maximum' }),
      {
        threshold: 1,
        comparison: GTE,
        periods: 1,
        description: '監査ログの写しに失敗して残っている呼び出しがあります（写しが欠けています）。',
      },
    );

    // ---- アラームの状態の変化を1年残す（アラームの履歴は30日しか残らない。稼働率の集計用。ADR-007） ----
    const alarmHistory = new logs.LogGroup(this, 'AlarmHistory', {
      logGroupName: n.alarmHistoryLogGroup,
      retention: logs.RetentionDays.ONE_YEAR,
      removalPolicy: removal,
    });
    new events.Rule(this, 'AlarmStateChange', {
      description: 'アラームの状態の変化を CloudWatch Logs（1年）に残す',
      eventPattern: {
        source: ['aws.cloudwatch'],
        detailType: ['CloudWatch Alarm State Change'],
        detail: { alarmName: [{ prefix: `${cfg.prefix}-` }] },
      },
      targets: [new targets.CloudWatchLogGroup(alarmHistory)],
    });

    // ---- EventBridge による通知（ops） ----
    const notifyOps = (
      ruleId: string,
      description: string,
      pattern: events.EventPattern,
      text: string,
    ) => {
      new events.Rule(this, ruleId, {
        description,
        eventPattern: pattern,
        targets: [
          new targets.SnsTopic(this.opsTopic, { message: events.RuleTargetInput.fromText(text) }),
        ],
      });
    };
    notifyOps(
      'RdsFailoverEvent',
      'RDS の切り替え・障害のイベント',
      {
        source: ['aws.rds'],
        detailType: ['RDS DB Instance Event'],
        detail: {
          SourceIdentifier: [n.dbIdentifier],
          EventCategories: ['failover', 'failure', 'low storage'],
        },
      },
      'RDS の切り替え・障害のイベントがありました。AWS のコンソールで内容を確認してください。',
    );
    notifyOps(
      'BackupJobFailed',
      'AWS Backup のジョブの失敗',
      {
        source: ['aws.backup'],
        detailType: ['Backup Job State Change', 'Copy Job State Change'],
        detail: { state: ['FAILED', 'EXPIRED', 'ABORTED'] },
      },
      'AWS Backup のジョブが失敗しました。バックアップ（大阪へのコピーを含む）の状態を確認してください。',
    );
    // 夜間の論理バックアップ・削除のタスクの失敗（RV6-003）。終了コードが 0 以外だけでなく、
    // 起動できなかった（stopCode が TaskFailedToStart）・終了コードがない（コンテナが動かなかった）場合も通知する。
    // 正常な終了（終了コード 0）・人／検知による停止（UserInitiated）は通知しない。
    notifyOps(
      'ScheduledTaskFailed',
      '夜間の論理バックアップ・削除のタスクの失敗（終了コード・起動の失敗）',
      {
        source: ['aws.ecs'],
        detailType: ['ECS Task State Change'],
        detail: {
          clusterArn: [app.cluster.clusterArn],
          lastStatus: ['STOPPED'],
          group: [`family:${n.families.backup}`, `family:${n.families.purge}`],
          $or: [
            { containers: { exitCode: [{ 'anything-but': 0 }] } },
            { containers: { exitCode: [{ exists: false }] } },
            { stopCode: ['TaskFailedToStart'] },
          ],
        },
      },
      '夜間の論理バックアップまたは削除のタスクが失敗しました（起動できなかった場合を含む）。ログ（/jobs）を確認してください。',
    );
    // Scheduler が RunTask を呼べなかった・捨てた（権限・上限・設定の誤り）：DLQ とメトリクス（RV6-003）
    const schedulerMetric = (metricName: string) =>
      new cloudwatch.Metric({
        namespace: 'AWS/Scheduler',
        metricName,
        dimensionsMap: { ScheduleGroup: 'default' },
        statistic: 'Sum',
        period: five,
      });
    mkAlarm('scheduler-target-errors', schedulerMetric('TargetErrorCount'), {
      threshold: 1,
      comparison: GTE,
      periods: 1,
      description:
        '定期処理（バックアップ・削除）の起動に失敗しました（スケジューラーの対象のエラー）。',
    });
    mkAlarm('scheduler-dropped', schedulerMetric('InvocationDroppedCount'), {
      threshold: 1,
      comparison: GTE,
      periods: 1,
      description: '定期処理（バックアップ・削除）の起動が破棄されました（再試行の上限）。',
    });
    mkAlarm(
      'scheduler-dlq',
      app.schedulerDlq.metricApproximateNumberOfMessagesVisible({
        period: five,
        statistic: 'Maximum',
      }),
      {
        threshold: 1,
        comparison: GTE,
        periods: 1,
        description:
          '定期処理（バックアップ・削除）の起動に失敗した呼び出しが残っています（スケジューラーの DLQ）。',
      },
    );
    // 成功の欠測：成功（終了コード 0）の通知が来ない＝止まっていることに気づく（起動も失敗も出ない場合の最後の砦）。
    // EventBridge のルールの一致数（TriggeredRules）を数える。ルールに送り先は要らない
    const successRule = (id: string, family: string, ruleName: string, hours: number) => {
      new events.Rule(this, id, {
        ruleName,
        description: `${family} のタスクの成功（終了コード 0）を数える（成功の欠測のアラーム用）`,
        eventPattern: {
          source: ['aws.ecs'],
          detailType: ['ECS Task State Change'],
          detail: {
            clusterArn: [app.cluster.clusterArn],
            lastStatus: ['STOPPED'],
            group: [`family:${family}`],
            stopCode: ['EssentialContainerExited'],
            containers: { exitCode: [0] },
          },
        },
      });
      mkAlarm(
        `${id.replace(/Succeeded$/, '').toLowerCase()}-success-missing`,
        new cloudwatch.Metric({
          namespace: 'AWS/Events',
          metricName: 'TriggeredRules',
          dimensionsMap: { RuleName: ruleName },
          statistic: 'Sum',
          period: cdk.Duration.hours(1),
        }),
        {
          threshold: 1,
          comparison: LT,
          periods: hours,
          description: `${family} のタスクの成功が${hours}時間ありません（止まっている可能性）。`,
          missing: cloudwatch.TreatMissingData.BREACHING,
        },
      );
    };
    // 夜間のバックアップは1日1回（26時間で欠測）。purge は毎時の実行がある（3時間で欠測）
    successRule('BackupSucceeded', n.families.backup, `${cfg.prefix}-backup-succeeded`, 26);
    successRule('PurgeSucceeded', n.families.purge, `${cfg.prefix}-purge-succeeded`, 3);
    // migrate・smoke のステートマシンの実行の失敗（リリースの作業中の失敗。ワークフローも結果を受け取る）
    for (const [id, sm] of [
      ['migrate-run', app.migrateStateMachine],
      ['smoke-run', app.smokeStateMachine],
    ] as const) {
      mkAlarm(`${id}-failed`, sm.metricFailed({ period: five, statistic: 'Sum' }), {
        threshold: 1,
        comparison: GTE,
        periods: 1,
        description: `${id === 'migrate-run' ? 'マイグレーション' : 'スモークテスト'}の実行が失敗しました（リリースの作業）。`,
      });
    }
    if (cfg.createGuardDutyDetector) {
      new guardduty.CfnDetector(this, 'GuardDuty', {
        enable: true,
        findingPublishingFrequency: 'FIFTEEN_MINUTES',
        // SEC-034：RDS・ECS（Fargate）の実行時・S3 の保護
        features: [
          { name: 'RDS_LOGIN_EVENTS', status: 'ENABLED' },
          { name: 'S3_DATA_EVENTS', status: 'ENABLED' },
          {
            name: 'RUNTIME_MONITORING',
            status: 'ENABLED',
            additionalConfiguration: [{ name: 'ECS_FARGATE_AGENT_MANAGEMENT', status: 'ENABLED' }],
          },
        ],
      });
    }
    notifyOps(
      'GuardDutyFinding',
      'GuardDuty の検出（重要度 4 以上）',
      {
        source: ['aws.guardduty'],
        detailType: ['GuardDuty Finding'],
        detail: { severity: [{ numeric: ['>=', 4] }] },
      },
      'GuardDuty が不審な動きを検出しました。AWS のコンソールで内容を確認してください。',
    );
    // SNS の購読は、届いたメールの解除のリンクで誰でも解除できる。認証つきの解除（AuthenticateOnUnsubscribe）は
    // CloudFormation で設定できないため、解除の操作を検知して通知する（SEC-034 の代替。運用手順書で購読を棚卸しする）
    notifyOps(
      'SnsUnsubscribed',
      'SNS の購読の解除の検知',
      {
        source: ['aws.sns'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: { eventSource: ['sns.amazonaws.com'], eventName: ['Unsubscribe'] },
      },
      '通知の購読が解除されました。宛先の一覧を確認してください（運用手順書の購読の棚卸し）。',
    );

    // ---- 権限の使用の通知（SEC-029・035・036）：ops と管理者の両方へ即時 ----
    const notifyBoth = (
      ruleId: string,
      description: string,
      pattern: events.EventPattern,
      text: string,
    ) => {
      new events.Rule(this, ruleId, {
        description,
        eventPattern: pattern,
        targets: [
          new targets.SnsTopic(this.opsTopic, { message: events.RuleTargetInput.fromText(text) }),
          new targets.SnsTopic(this.adminTopic, { message: events.RuleTargetInput.fromText(text) }),
        ],
      });
    };
    const ssoAssume = (permissionSet: string): events.EventPattern => ({
      source: ['aws.sts'],
      detailType: ['AWS API Call via CloudTrail'],
      detail: {
        eventSource: ['sts.amazonaws.com'],
        eventName: ['AssumeRoleWithSAML'],
        requestParameters: { roleArn: [{ wildcard: `*AWSReservedSSO_${permissionSet}_*` }] },
      },
    });
    notifyBoth(
      'BreakGlassUsed',
      'BreakGlass の許可セットが使われた（SEC-029）',
      ssoAssume('BreakGlass'),
      '【緊急】BreakGlass（緊急用の管理者権限）が使われました。事後に理由と操作の記録を運用手順書の様式で報告してください。',
    );
    notifyBoth(
      'ProdRestoreAssumed',
      'ProdRestore の許可セットの引き受け（SEC-035）',
      ssoAssume('ProdRestore'),
      '本番データの復元用の権限（ProdRestore）が引き受けられました。割り当てを承認した記録と照合してください。',
    );
    notifyBoth(
      'RestoreRoleAssumed',
      '復元用のロール（prod-restore）の引き受け（SEC-035）',
      {
        source: ['aws.sts'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['sts.amazonaws.com'],
          eventName: ['AssumeRole'],
          requestParameters: { roleArn: [n.restoreRoleArn] },
        },
      },
      '本番データの復元用のロール（prod-restore）が引き受けられました。復元の作業の記録と照合してください。',
    );
    notifyBoth(
      'ProdAuditAssumed',
      'ProdAudit の割り当て（SEC-036）',
      ssoAssume('ProdAudit'),
      '監査ログの閲覧権限（ProdAudit）が使われました。割り当ての記録と照合してください（作業者本人でないこと）。',
    );
    notifyBoth(
      'KeyPolicyChanged',
      '鍵ポリシー・鍵の削除予約の変更（SEC-036）',
      {
        source: ['aws.kms'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['kms.amazonaws.com'],
          eventName: ['PutKeyPolicy', 'ScheduleKeyDeletion', 'DisableKey'],
        },
      },
      'KMS の鍵ポリシーの変更・削除予約・無効化がありました。変更の記録と照合してください。',
    );

    // migrate・smoke のステートマシンの定義・ロールの変更が、CloudFormation の実行ロール以外から行われた（ADR-010 追記案 F の 4.）
    notifyOps(
      'StateMachineChangedOutsideCfn',
      'migrate・smoke のステートマシンの変更の検知（CloudFormation の実行ロール以外）',
      {
        source: ['aws.states'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['states.amazonaws.com'],
          eventName: ['CreateStateMachine', 'UpdateStateMachine', 'DeleteStateMachine'],
          userIdentity: {
            sessionContext: {
              sessionIssuer: { userName: [{ 'anything-but': n.cfnExecRoleName }] },
            },
          },
        },
      },
      'migrate・smoke のステートマシンが、CloudFormation の実行ロール以外から変更されました。変更の記録（CloudTrail）と照合してください。',
    );

    // 認証された役割（AssumedRole）以外（IAM ユーザー・ルートなど）からの変更も通知する（SEC-128）
    notifyOps(
      'StateMachineChangedByNonRole',
      'ステートマシンの変更の検知（役割以外の主体）',
      {
        source: ['aws.states'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['states.amazonaws.com'],
          eventName: ['CreateStateMachine', 'UpdateStateMachine', 'DeleteStateMachine'],
          userIdentity: { type: [{ 'anything-but': 'AssumedRole' }] },
        },
      },
      'ステートマシンが、役割以外の主体（IAM ユーザー・ルートなど）から変更されました。変更の記録（CloudTrail）と照合してください。',
    );

    // restore（復元の作業の入れ物）の起動は、必ず運用と管理者の両方へ通知する（SEC-125）
    notifyBoth(
      'RestoreTaskStarted',
      'restore のタスクの起動（SEC-125）',
      {
        source: ['aws.ecs'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['ecs.amazonaws.com'],
          eventName: ['RunTask'],
          requestParameters: { taskDefinition: [{ wildcard: `*${n.families.restore}*` }] },
        },
      },
      '復元の作業の入れ物（restore）のタスクが起動されました。復元の作業の記録・承認と照合してください（作業の後は StopTask で停止します）。',
    );
    // restore の稼働が3時間を超えた（entrypoint が警告の行を出す。4時間で自動終了）：両方へ通知
    const restoreLong = new logs.MetricFilter(this, 'RestoreRunningTooLong', {
      logGroup: app.jobsLogGroup,
      metricNamespace: `${cfg.prefix}/Security`,
      metricName: 'RestoreRunningTooLong',
      filterPattern: logs.FilterPattern.anyTerm('restore: 稼働が3時間を超えました'),
      metricValue: '1',
      defaultValue: 0,
    });
    mkAlarm('restore-running-too-long', restoreLong.metric({ period: five, statistic: 'Sum' }), {
      threshold: 1,
      comparison: GTE,
      periods: 1,
      description:
        '復元の作業の入れ物（restore）が3時間を超えて動いています。作業が終わっていれば停止してください（4時間で自動終了）。',
      action: toAdmin,
    }).addAlarmAction(toOps);

    // タスクの外から上限と警報を効かせる（SEC-132）：5分ごとに ECS の状態（稼働時間）を調べ、3時間で通知、4時間で StopTask。
    // タスクの中の entrypoint の上限・警告の行（上のアラーム）は、二重の防御として残す
    const watchdogLogs = new logs.LogGroup(this, 'RestoreWatchdogLogs', {
      retention: logs.RetentionDays.ONE_YEAR,
      removalPolicy: removal,
    });
    const watchdog = new lambda.Function(this, 'RestoreWatchdog', {
      functionName: `${cfg.prefix}-restore-watchdog`,
      description:
        'restore のタスクの稼働が3時間で通知・4時間で停止（タスクの外から。SEC-125・132）',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(
        path.join(import.meta.dirname, '..', 'lambda', 'restore-watchdog'),
      ),
      timeout: cdk.Duration.seconds(60),
      logGroup: watchdogLogs,
      environment: {
        CLUSTER_NAME: n.clusterName,
        FAMILY: n.families.restore,
        TOPIC_ARNS: JSON.stringify([this.opsTopic.topicArn, this.adminTopic.topicArn]),
        WARN_MINUTES: '180',
        MAX_MINUTES: '240',
      },
    });
    watchdog.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ecs:ListTasks'],
        resources: ['*'],
        conditions: { ArnEquals: { 'ecs:cluster': app.cluster.clusterArn } },
      }),
    );
    watchdog.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ecs:DescribeTasks', 'ecs:StopTask'],
        resources: [`arn:aws:ecs:${cfg.region}:${cfg.account}:task/${n.clusterName}/*`],
        conditions: { ArnEquals: { 'ecs:cluster': app.cluster.clusterArn } },
      }),
    );
    this.opsTopic.grantPublish(watchdog);
    this.adminTopic.grantPublish(watchdog);
    this.snsKey.grantEncryptDecrypt(watchdog);
    new events.Rule(this, 'RestoreWatchdogSchedule', {
      description: 'restore のタスクの稼働時間を5分ごとに調べる（SEC-132）',
      schedule: events.Schedule.rate(cdk.Duration.minutes(5)),
      targets: [new targets.LambdaFunction(watchdog)],
    });
    mkAlarm('restore-watchdog-errors', watchdog.metricErrors({ period: five, statistic: 'Sum' }), {
      threshold: 1,
      comparison: GTE,
      periods: 1,
      description:
        'restore の稼働の監視（Lambda）がエラーになりました（上限・警報が効いていない可能性）。',
    });

    // ---- migrate・smoke・restore のタスク定義の検知（SEC-030・037・126。防止ではなく事後の封じ込め） ----
    const guardLogs = new logs.LogGroup(this, 'GuardLogs', {
      retention: logs.RetentionDays.ONE_YEAR,
      removalPolicy: removal,
    });
    this.guardFunction = new lambda.Function(this, 'TaskDefGuard', {
      functionName: `${cfg.prefix}-taskdef-guard`,
      description: 'migrate・smoke のタスク定義の想定外の登録・起動を検知して封じ込める（SEC-037）',
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(import.meta.dirname, '..', 'lambda', 'taskdef-guard')),
      timeout: cdk.Duration.seconds(30),
      logGroup: guardLogs,
      retryAttempts: 2,
      environment: {
        GUARDED_FAMILIES: JSON.stringify([
          n.families.migrate,
          n.families.smoke,
          n.families.restore,
        ]),
        // restore の RunTask を呼んでよいのは復元用ロールだけ（SEC-126）
        RESTORE_FAMILY: n.families.restore,
        RESTORE_ROLE_NAME: n.restoreRoleName,
        RESTORE_SECURITY_GROUP_ID: network.taskSgs.restore.securityGroupId,
        // RunTask を呼んでよいのは、migrate・smoke のステートマシンのロールだけ（ADR-010 追記案 F の 4.）
        STATE_MACHINE_ROLE_NAMES: JSON.stringify([
          n.roleName('migrate-sfn'),
          n.roleName('smoke-sfn'),
        ]),
        CFN_EXEC_ROLE_NAME: n.cfnExecRoleName,
        APP_STACK_NAME: appStackName,
        CLUSTER_NAME: n.clusterName,
        TOPIC_ARN: this.opsTopic.topicArn,
      },
    });
    const fn = this.guardFunction;
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ecs:DeregisterTaskDefinition'],
        resources: [
          `arn:aws:ecs:${cfg.region}:${cfg.account}:task-definition/${n.families.migrate}:*`,
          `arn:aws:ecs:${cfg.region}:${cfg.account}:task-definition/${n.families.smoke}:*`,
          `arn:aws:ecs:${cfg.region}:${cfg.account}:task-definition/${n.families.restore}:*`,
        ],
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ecs:StopTask'],
        resources: [`arn:aws:ecs:${cfg.region}:${cfg.account}:task/${n.clusterName}/*`],
        conditions: { ArnEquals: { 'ecs:cluster': app.cluster.clusterArn } },
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        // 100件を超えるスタックでも見落とさないよう、ページ送りできる ListStackResources を使う（SEC-128）
        actions: ['cloudformation:ListStackResources'],
        resources: [`arn:aws:cloudformation:${cfg.region}:${cfg.account}:stack/${appStackName}/*`],
      }),
    );
    this.opsTopic.grantPublish(fn);
    this.snsKey.grantEncryptDecrypt(fn);
    new events.Rule(this, 'TaskDefGuardRule', {
      description:
        'ECS の RegisterTaskDefinition・RunTask を検知の Lambda へ（対象のファミリーの判定は Lambda）',
      eventPattern: {
        source: ['aws.ecs'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['ecs.amazonaws.com'],
          eventName: ['RegisterTaskDefinition', 'RunTask'],
        },
      },
      targets: [new targets.LambdaFunction(fn, { retryAttempts: 2 })],
    });
    // 検知の Lambda 自身の失敗も通知する
    mkAlarm('taskdef-guard-errors', fn.metricErrors({ period: five, statistic: 'Sum' }), {
      threshold: 1,
      comparison: GTE,
      periods: 1,
      description: '想定外のタスク定義の検知の仕組み（Lambda）がエラーになりました。',
    });
  }
}
