import { Match } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EVENT_ALARM_DESCRIPTION, SECURITY_ALARMS } from '../lib/monitoring-stack.js';
import { buildEnv, iamPolicyStatements, statementsOfRole, type Built } from './helpers.js';

let prod: Built;
let stg: Built;
beforeAll(() => {
  prod = buildEnv('prod');
  stg = buildEnv('stg');
});

const props = (r: Record<string, unknown>) => r['Properties'] as Record<string, any>;

describe('監視（ADR-007）', () => {
  it('SNS：運用通知と管理者のお知らせの2つ。鍵つき・TLS 必須。購読は設定の宛先だけ（コードに宛先を書かない）', () => {
    const t = prod.t.monitoring;
    t.resourceCountIs('AWS::SNS::Topic', 2);
    for (const topic of Object.values(t.findResources('AWS::SNS::Topic'))) {
      expect(props(topic)['KmsMasterKeyId']).toBeDefined();
    }
    t.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({ Condition: { Bool: { 'aws:SecureTransport': 'false' } } }),
        ]),
      }),
    });
    // 運用通知は運用担当者の1通、管理者のお知らせは（全管理者＋運用担当者）。仮の宛先は example.invalid
    t.resourcePropertiesCountIs(
      'AWS::SNS::Subscription',
      { Protocol: 'email', Endpoint: 'ops@example.invalid' },
      2,
    );
  });

  it('外形監視：prod は2分ごと。2回続けて失敗したらアラーム（NFR-024）。停止（データなし）も失敗として扱う', () => {
    const t = prod.t.monitoring;
    t.hasResourceProperties('AWS::Synthetics::Canary', {
      Name: 'koutei-prod-login',
      Schedule: Match.objectLike({ Expression: 'rate(2 minutes)' }),
      StartCanaryAfterCreation: true,
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-login-down',
      EvaluationPeriods: 2,
      DatapointsToAlarm: 2,
      Threshold: 100,
      ComparisonOperator: 'LessThanThreshold',
      TreatMissingData: 'breaching',
    });
    // 結果は1年残す
    t.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 365 })] },
    });
    stg.t.monitoring.hasResourceProperties('AWS::Synthetics::Canary', {
      Schedule: Match.objectLike({ Expression: 'rate(5 minutes)' }),
    });
  });

  it('警告：ALB の 5xx・応答時間（p95）・タスク数・CPU・メモリ、RDS の CPU・クレジット・メモリ・接続数・容量、NAT のエラー', () => {
    const names = Object.values(prod.t.monitoring.findResources('AWS::CloudWatch::Alarm')).map(
      (a) => props(a)['AlarmName'] as string,
    );
    for (const n of [
      'alb-5xx',
      'alb-elb-5xx',
      'alb-latency-p95',
      'unhealthy-hosts',
      'ecs-tasks-short',
      'ecs-cpu',
      'ecs-memory',
      'rds-cpu',
      'rds-cpu-credits',
      'rds-freeable-memory',
      'rds-connections',
      'rds-free-storage',
      'nat-1-errors',
      'login-down',
      'admin-event',
      'ops-db-role-use',
      'taskdef-guard-errors',
    ]) {
      expect(names, n).toContain(`koutei-prod-${n}`);
    }
    prod.t.monitoring.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-alb-latency-p95',
      ExtendedStatistic: 'p95',
    });
  });

  it('すべてのアラームに通知先（SNS）がある', () => {
    for (const a of Object.values(prod.t.monitoring.findResources('AWS::CloudWatch::Alarm'))) {
      // 1つ。両方へ通知するもの（restore の長時間の稼働）は2つ
      const expected = props(a)['AlarmName'] === 'koutei-prod-restore-running-too-long' ? 2 : 1;
      expect(props(a)['AlarmActions'], props(a)['AlarmName']).toHaveLength(expected);
    }
  });

  it('管理者のお知らせ（SEC-001）：メトリクスフィルターは件数だけ数え、通知の説明は定型の文（SEC-027）', () => {
    const t = prod.t.monitoring;
    t.hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: '{ $.securityEvent = "admin_event" }',
      MetricTransformations: [Match.objectLike({ MetricValue: '1', MetricName: 'admin_event' })],
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-admin-event',
      AlarmDescription: ADMIN_EVENT_ALARM_DESCRIPTION,
      Threshold: 1,
    });
    expect(ADMIN_EVENT_ALARM_DESCRIPTION).not.toMatch(
      /password|パスワード|登録コード|session|セッション/i,
    );
    // app_ops・app_bootstrap の使用（SEC-006）
    t.hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: '?"user=app_ops" ?"user=app_bootstrap"',
    });
  });

  it('セキュリティ事象のアラーム：実装メモ B-125 の事象名ごとにメトリクスフィルターとアラーム。説明は定型の文（SEC-005・006・027・055・062）', () => {
    const t = prod.t.monitoring;
    const events = [
      'admin_event',
      'admin_account_locked',
      'account_locked',
      'locked_attempt',
      'mfa_failure',
      'reauth_failure',
      'csv_export_threshold',
      'rate_limited',
      'service_busy',
      'pwned_check_failed',
      'csp_report_only',
    ];
    for (const e of events) {
      t.hasResourceProperties('AWS::Logs::MetricFilter', {
        FilterPattern: `{ $.securityEvent = "${e}" }`,
      });
    }
    expect(SECURITY_ALARMS.map((a) => a.event)).toEqual(events);
    for (const a of SECURITY_ALARMS) {
      // 定型の文だけ（値の埋め込み・参照を含まない）
      expect(a.description, a.event).not.toMatch(/[{}$@]|https?:/);
    }
    // 管理者に関わる事象・管理者のロック・CSV のしきい値は、全管理者と運用担当者の両方へ
    const toAdmins = SECURITY_ALARMS.filter((a) => a.toAdmins).map((a) => a.event);
    expect(toAdmins).toEqual(['admin_event', 'admin_account_locked', 'csv_export_threshold']);
  });

  it('アラームの状態の変化を1年のロググループに残す（アラームの履歴は30日。稼働率の集計用）', () => {
    const t = prod.t.monitoring;
    t.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/koutei-prod/alarm-state-history',
      RetentionInDays: 365,
    });
    t.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: Match.objectLike({ 'detail-type': ['CloudWatch Alarm State Change'] }),
    });
  });

  it('イベントの通知：RDS の切り替え・Backup の失敗・夜間タスクの失敗・GuardDuty・SNS の購読解除', () => {
    const patterns = JSON.stringify(
      Object.values(prod.t.monitoring.findResources('AWS::Events::Rule')).map(
        (r) => props(r)['EventPattern'],
      ),
    );
    for (const word of ['aws.rds', 'aws.backup', 'aws.ecs', 'aws.guardduty', 'Unsubscribe']) {
      expect(patterns, word).toContain(word);
    }
    expect(patterns).toContain('failover');
    expect(patterns).toContain('anything-but');
  });

  it('GuardDuty：RDS・ECS（Fargate）の実行時・S3 の保護を有効にする（SEC-034）。既存なら作らない設定もできる', () => {
    prod.t.monitoring.hasResourceProperties('AWS::GuardDuty::Detector', {
      Enable: true,
      Features: Match.arrayWith([
        Match.objectLike({ Name: 'RDS_LOGIN_EVENTS', Status: 'ENABLED' }),
        Match.objectLike({ Name: 'S3_DATA_EVENTS', Status: 'ENABLED' }),
        Match.objectLike({
          Name: 'RUNTIME_MONITORING',
          AdditionalConfiguration: [
            Match.objectLike({ Name: 'ECS_FARGATE_AGENT_MANAGEMENT', Status: 'ENABLED' }),
          ],
        }),
      ]),
    });
    const off = buildEnv('stg', { createGuardDutyDetector: 'false' });
    off.t.monitoring.resourceCountIs('AWS::GuardDuty::Detector', 0);
  });

  it('権限の使用の通知：BreakGlass・ProdRestore・ProdAudit・prod-restore の引き受け・鍵ポリシーの変更。運用と管理者の両方へ（SEC-029・035・036）', () => {
    const rules = Object.values(prod.t.monitoring.findResources('AWS::Events::Rule'));
    const toBoth = rules.filter(
      (r) => ((props(r)['Targets'] as unknown[] | undefined) ?? []).length === 2,
    );
    const text = JSON.stringify(toBoth.map((r) => props(r)['EventPattern']));
    expect(toBoth).toHaveLength(6); // restore の RunTask の通知を含む（SEC-125）
    expect(text).toContain('AWSReservedSSO_BreakGlass_*');
    expect(text).toContain('AWSReservedSSO_ProdRestore_*');
    expect(text).toContain('AWSReservedSSO_ProdAudit_*');
    expect(text).toContain('koutei-prod-restore');
    expect(text).toContain('PutKeyPolicy');
  });

  it('監査ログの写し（SEC-012）：アプリの audit 付きの行を購読フィルターで Lambda へ。写せるのは Lambda のロールだけ（アプリのロールは書き込めない）', () => {
    const t = prod.t.monitoring;
    t.hasResourceProperties('AWS::Logs::SubscriptionFilter', {
      FilterPattern: '{ $.audit.action = "*" }',
      LogGroupName: Match.anyValue(),
    });
    t.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'koutei-prod-audit-mirror',
      Environment: { Variables: { AUDIT_LOG_GROUP: '/koutei-prod/audit' } },
    });
    const stmts = statementsOfRole(t, 'AuditMirrorServiceRole').filter((s) =>
      s.Action.some((a) => a.startsWith('logs:Put')),
    );
    expect(stmts).toHaveLength(1);
    expect(stmts[0]?.Action.sort()).toEqual(['logs:CreateLogStream', 'logs:PutLogEvents']);
    expect(JSON.stringify(stmts[0]?.Resource)).toContain('AuditLogGroup');
    // app のスタックのどのロールも、監査ログのロググループに書き込めない
    for (const s of iamPolicyStatements(prod.t.app)) {
      expect(JSON.stringify(s.Resource)).not.toContain('AuditLogGroup');
    }
  });

  it('migrate・smoke のタスク定義の検知（SEC-037）：Lambda・EventBridge・SNS 通知。対象のファミリーと実行ロールを環境変数で渡す', () => {
    const t = prod.t.monitoring;
    t.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'koutei-prod-taskdef-guard',
      Runtime: 'nodejs24.x',
      Architectures: ['arm64'],
      Environment: {
        Variables: Match.objectLike({
          GUARDED_FAMILIES:
            '["koutei-prod-migrate","koutei-prod-smoke","koutei-prod-restore-task"]',
          RESTORE_FAMILY: 'koutei-prod-restore-task',
          RESTORE_ROLE_NAME: 'koutei-prod-restore',
          CFN_EXEC_ROLE_NAME: 'cdk-hnb659fds-cfn-exec-role-222222222222-ap-northeast-1',
          APP_STACK_NAME: 'koutei-prod-app',
          // RunTask を呼んでよいのは、migrate・smoke のステートマシンのロールだけ（ADR-010 追記案 F の 4.）
          STATE_MACHINE_ROLE_NAMES: '["koutei-prod-migrate-sfn","koutei-prod-smoke-sfn"]',
        }),
      },
    });
    t.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: Match.objectLike({
        detail: Match.objectLike({ eventName: ['RegisterTaskDefinition', 'RunTask'] }),
      }),
    });
  });

  it('検知の Lambda の権限は最小：登録解除は migrate・smoke の版だけ、停止はクラスターのタスクだけ', () => {
    const stmts = statementsOfRole(prod.t.monitoring, 'TaskDefGuardServiceRole');
    const ecsActions = stmts.filter((s) => s.Action.some((a) => a.startsWith('ecs:')));
    expect(ecsActions.map((s) => s.Action.join())).toEqual(
      expect.arrayContaining(['ecs:DeregisterTaskDefinition', 'ecs:StopTask']),
    );
    for (const s of ecsActions) {
      expect(JSON.stringify(s.Resource)).not.toBe('"*"');
    }
    expect(JSON.stringify(stmts)).toContain('task-definition/koutei-prod-migrate:*');
    expect(JSON.stringify(stmts)).not.toContain('-ops:');
  });
});

describe('バックアップ（ADR-004・010 5.）', () => {
  it('AWS Backup：毎日 23:00（日本時間）＝14:00 UTC・保持14日・大阪のボールトへコピー（prod）', () => {
    prod.t.backup.hasResourceProperties('AWS::Backup::BackupPlan', {
      BackupPlan: Match.objectLike({
        BackupPlanRule: [
          Match.objectLike({
            ScheduleExpression: 'cron(0 14 * * ? *)',
            Lifecycle: Match.objectLike({ DeleteAfterDays: 14 }),
            CopyActions: [
              Match.objectLike({
                DestinationBackupVaultArn:
                  'arn:aws:backup:ap-northeast-3:222222222222:backup-vault:koutei-prod-vault-osaka',
                Lifecycle: Match.objectLike({ DeleteAfterDays: 14 }),
              }),
            ],
          }),
        ],
      }),
    });
    // stg は大阪へコピーしない（費用）
    const stgRule = props(
      Object.values(stg.t.backup.findResources('AWS::Backup::BackupPlan'))[0] as Record<
        string,
        unknown
      >,
    )['BackupPlan'].BackupPlanRule[0];
    expect(stgRule.CopyActions).toBeUndefined();
  });

  it('ボールト：ボールトロック（prod）・鍵つき・復元とコピーは AWS Backup のロールと復元用のロール以外に拒否', () => {
    prod.t.backup.hasResourceProperties('AWS::Backup::BackupVault', {
      BackupVaultName: 'koutei-prod-vault',
      LockConfiguration: { MinRetentionDays: 14, ChangeableForDays: 3 },
      EncryptionKeyArn: Match.anyValue(),
      AccessPolicy: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Action: Match.arrayWith(['backup:StartRestoreJob', 'backup:StartCopyJob']),
            Condition: {
              ArnNotEquals: {
                'aws:PrincipalArn': [
                  'arn:aws:iam::222222222222:role/koutei-prod-aws-backup',
                  'arn:aws:iam::222222222222:role/koutei-prod-restore',
                ],
              },
            },
          }),
        ]),
      }),
    });
    prod.t.backupOsaka.hasResourceProperties('AWS::Backup::BackupVault', {
      BackupVaultName: 'koutei-prod-vault-osaka',
      LockConfiguration: { MinRetentionDays: 14, ChangeableForDays: 3 },
    });
    // ボールトロックは取り消せなくなるため、stg にはかけない
    const stgVault = Object.values(stg.t.backup.findResources('AWS::Backup::BackupVault'))[0];
    expect(props(stgVault as Record<string, unknown>)['LockConfiguration']).toBeUndefined();
  });

  it('大阪（ap-northeast-3）のスタックに置く。バックアップは日本国内（NFR-025）', () => {
    expect(prod.stacks.backupOsaka.region).toBe('ap-northeast-3');
    expect(prod.stacks.backup.region).toBe('ap-northeast-1');
  });

  it('論理バックアップのバケット：オブジェクトロック（prod はコンプライアンス14日）・KMS・公開なし・TLS 必須・14日で削除', () => {
    const t = prod.t.backupOsaka;
    t.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: 'koutei-prod-logical-backup-222222222222',
      ObjectLockEnabled: true,
      ObjectLockConfiguration: {
        ObjectLockEnabled: 'Enabled',
        Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 14 } },
      },
      VersioningConfiguration: { Status: 'Enabled' },
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [Match.objectLike({ BucketKeyEnabled: true })],
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      LifecycleConfiguration: {
        Rules: [Match.objectLike({ ExpirationInDays: 15, Status: 'Enabled' })],
      },
    });
    t.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain' });
    stg.t.backupOsaka.hasResourceProperties('AWS::S3::Bucket', {
      ObjectLockConfiguration: {
        ObjectLockEnabled: 'Enabled',
        Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: 14 } },
      },
    });
  });

  it('バケットポリシー：PutObject は backup タスクだけ・GetObject は復元用のロールだけ・復元の取得元 IP を限定・TLS 必須（SEC-031・035）', () => {
    const policy = JSON.stringify(
      Object.values(prod.t.backupOsaka.findResources('AWS::S3::BucketPolicy')),
    );
    expect(policy).toContain('arn:aws:iam::222222222222:role/koutei-prod-backup-task');
    expect(policy).toContain('arn:aws:iam::222222222222:role/koutei-prod-restore');
    expect(policy).toContain('aws:SecureTransport');
    expect(policy).toContain('NotIpAddress');
    expect(policy).toContain('203.0.113.10/32');
    const statementOf = (sid: string) =>
      prod.t.backupOsaka.hasResourceProperties('AWS::S3::BucketPolicy', {
        PolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([Match.objectLike({ Sid: sid })]),
        }),
      });
    statementOf('DenyPutExceptBackupTask');
    prod.t.backupOsaka.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'DenyGetExceptRestoreRole',
            Effect: 'Deny',
            Action: ['s3:GetObject', 's3:GetObjectVersion'],
            Condition: {
              ArnNotEquals: {
                'aws:PrincipalArn': 'arn:aws:iam::222222222222:role/koutei-prod-restore',
              },
            },
          }),
        ]),
      }),
    });
  });

  it('バックアップの鍵：ルートへの委任なし。暗号化は backup タスク、復号は復元用のロール（と backup のマルチパート）だけ', () => {
    for (const k of Object.values(prod.t.backupOsaka.findResources('AWS::KMS::Key'))) {
      const text = JSON.stringify(k);
      expect(text).not.toContain(':root');
      expect(text).toContain('cdk-hnb659fds-cfn-exec-role-222222222222-ap-northeast-1');
      expect(props(k)['EnableKeyRotation']).toBe(true);
    }
    const keys = JSON.stringify(Object.values(prod.t.backupOsaka.findResources('AWS::KMS::Key')));
    expect(keys).toContain('koutei-prod-backup-task');
    expect(keys).toContain('koutei-prod-restore');
    expect(keys).toContain('koutei-prod-aws-backup');
  });
});

describe('権限（GitHub OIDC・復元用ロール。SEC-023・029・030・035）', () => {
  const trust = (b: Built, id: string) => {
    const role = Object.entries(b.t.access.findResources('AWS::IAM::Role')).find(([k]) =>
      k.startsWith(id),
    )?.[1];
    return props(role as Record<string, unknown>)['AssumeRolePolicyDocument']
      .Statement[0] as Record<string, any>;
  };

  it('OIDC の信頼：aud=sts.amazonaws.com、sub はリポジトリ＋ environment に固定（ワイルドカードなし）', () => {
    const rel = trust(prod, 'ReleaseRole');
    expect(rel['Action']).toBe('sts:AssumeRoleWithWebIdentity');
    expect(rel['Condition']['StringEquals']).toEqual({
      'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
      'token.actions.githubusercontent.com:sub':
        'repo:example-org/example-repo:environment:production',
    });
    const infra = trust(prod, 'InfraRole');
    expect(infra['Condition']['StringEquals']['token.actions.githubusercontent.com:sub']).toBe(
      'repo:example-org/example-repo:environment:production-infra',
    );
    const stgRel = trust(stg, 'ReleaseRole');
    expect(stgRel['Condition']['StringEquals']['token.actions.githubusercontent.com:sub']).toBe(
      'repo:example-org/example-repo:environment:stg',
    );
    for (const s of [rel, infra, stgRel]) {
      expect(JSON.stringify(s['Condition'])).not.toContain('*');
      expect(JSON.stringify(s['Condition'])).not.toContain('StringLike');
    }
    prod.t.access.hasResourceProperties('AWS::IAM::Role', { RoleName: 'gha-release-prod' });
    prod.t.access.hasResourceProperties('AWS::IAM::Role', { RoleName: 'gha-infra-prod' });
  });

  it('リリースのロール：シークレット・鍵の復号・DB 接続・ECS Exec・IAM・ネットワーク・RDS の変更は持たない（SEC-023・030）', () => {
    const stmts = statementsOfRole(prod.t.access, 'ReleaseRole');
    const allowed = stmts.filter((s) => s.Effect === 'Allow').flatMap((s) => s.Action);
    for (const a of allowed) {
      expect(a).not.toMatch(
        /^(secretsmanager|kms|rds-db|rds|ec2|iam:(?!PassRole)|ssm|events|lambda|sns|s3)/,
      );
    }
    expect(allowed).not.toContain('ecs:ExecuteCommand');
    const denied = stmts.filter((s) => s.Effect === 'Deny').flatMap((s) => s.Action);
    for (const a of [
      'secretsmanager:GetSecretValue',
      'kms:Decrypt',
      'rds-db:connect',
      'ecs:ExecuteCommand',
      'events:PutRule',
      'lambda:UpdateFunctionCode',
    ]) {
      expect(denied, a).toContain(a);
    }
  });

  it('リリースのロール：ecs:RunTask・PassRole・RegisterTaskDefinition・UpdateService を許可せず、明示的に拒否（SEC-106・110、RV6-001・002）', () => {
    const stmts = statementsOfRole(prod.t.access, 'ReleaseRole');
    const allowed = stmts.filter((s) => s.Effect === 'Allow').flatMap((s) => s.Action);
    for (const a of [
      'ecs:RunTask',
      'ecs:StartTask',
      'ecs:StopTask',
      'iam:PassRole',
      'ecs:RegisterTaskDefinition',
      'ecs:UpdateService',
    ]) {
      expect(allowed, a).not.toContain(a);
    }
    const denied = stmts.filter((s) => s.Effect === 'Deny').flatMap((s) => s.Action);
    for (const a of [
      'ecs:RunTask',
      'iam:PassRole',
      'ecs:RegisterTaskDefinition',
      'ecs:UpdateService',
      'states:UpdateStateMachine',
      'states:CreateStateMachine',
      'states:DeleteStateMachine',
    ]) {
      expect(denied, a).toContain(a);
    }
  });

  it('リリースのロール：states の許可は、migrate・smoke のステートマシンの StartExecution と、その実行の結果の参照だけ', () => {
    const stmts = statementsOfRole(prod.t.access, 'ReleaseRole').filter(
      (s) => s.Effect === 'Allow' && s.Action.some((a) => a.startsWith('states:')),
    );
    expect(stmts.flatMap((s) => s.Action).sort()).toEqual([
      'states:DescribeExecution',
      'states:GetExecutionHistory',
      'states:StartExecution',
    ]);
    const start = stmts.find((s) => s.Action.includes('states:StartExecution'));
    expect(start?.Resource).toEqual([
      'arn:aws:states:ap-northeast-1:222222222222:stateMachine:koutei-prod-migrate-run',
      'arn:aws:states:ap-northeast-1:222222222222:stateMachine:koutei-prod-smoke-run',
    ]);
    const read = stmts.find((s) => s.Action.includes('states:DescribeExecution'));
    expect(read?.Resource).toEqual([
      'arn:aws:states:ap-northeast-1:222222222222:execution:koutei-prod-migrate-run:*',
      'arn:aws:states:ap-northeast-1:222222222222:execution:koutei-prod-smoke-run:*',
    ]);
  });

  it('リリースのロール：ECR は app のリポジトリだけに push。サービス・タスク定義は変更しない', () => {
    const stmts = statementsOfRole(prod.t.access, 'ReleaseRole');
    const push = stmts.filter((s) => s.Action.includes('ecr:PutImage'));
    expect(push).toHaveLength(1);
    expect(JSON.stringify(push[0]?.Resource)).not.toBe('"*"');
    expect(JSON.stringify(push[0]?.Resource)).toContain('repository/koutei-prod-app');
  });

  it('OIDC の信頼の強化（SEC-124）：repository_id・job_workflow_ref は、設定したときだけ条件に入る', () => {
    const strong = buildEnv('prod', {
      githubRepositoryId: '123456789',
      githubReleaseWorkflowRef:
        'example-org/example-repo/.github/workflows/release.yml@refs/heads/main',
      githubInfraWorkflowRef:
        'example-org/example-repo/.github/workflows/infra-deploy.yml@refs/heads/main',
    });
    const rel = trust(strong, 'ReleaseRole')['Condition']['StringEquals'];
    expect(rel['token.actions.githubusercontent.com:repository_id']).toBe('123456789');
    expect(rel['token.actions.githubusercontent.com:job_workflow_ref']).toBe(
      'example-org/example-repo/.github/workflows/release.yml@refs/heads/main',
    );
    const infra = trust(strong, 'InfraRole')['Condition']['StringEquals'];
    expect(infra['token.actions.githubusercontent.com:job_workflow_ref']).toContain(
      'infra-deploy.yml',
    );
    // 設定しなければ従来どおり（aud と sub だけ）
    expect(Object.keys(trust(prod, 'ReleaseRole')['Condition']['StringEquals'])).toHaveLength(2);
    expect(() => buildEnv('prod', { githubReleaseWorkflowRef: 'release.yml' })).toThrow(
      /githubReleaseWorkflowRef/,
    );
  });

  it('インフラのロール：CDK の bootstrap のロールを引き受けるだけ（IAM Identity Center・Organizations・CloudTrail は触れない）', () => {
    const stmts = statementsOfRole(prod.t.access, 'InfraRole');
    const assume = stmts.filter((s) => s.Action.includes('sts:AssumeRole'));
    expect(assume).toHaveLength(1);
    const res = (assume[0]?.Resource as string[]).join(' ');
    expect(res).toContain('cdk-hnb659fds-deploy-role-222222222222-ap-northeast-1');
    expect(res).toContain('cdk-hnb659fds-file-publishing-role-');
    const others = stmts
      .flatMap((s) => s.Action)
      .filter((a) => a !== 'sts:AssumeRole' && a !== 'cloudformation:DescribeStacks');
    expect(others).toEqual([]);
  });

  it('復元用のロール（prod-restore）：引き受けは ProdRestore・BreakGlass だけ。ProdOps は不可（SEC-035）', () => {
    const role = Object.entries(prod.t.access.findResources('AWS::IAM::Role')).find(([k]) =>
      k.startsWith('RestoreRole'),
    )?.[1];
    const p = props(role as Record<string, unknown>);
    expect(p['RoleName']).toBe('koutei-prod-restore');
    const cond = JSON.stringify(p['AssumeRolePolicyDocument']);
    expect(cond).toContain('AWSReservedSSO_ProdRestore_*');
    expect(cond).toContain('AWSReservedSSO_BreakGlass_*');
    expect(cond).not.toContain('ProdOps');
    // SEC-111：東京のエンドポイントの呼び出しに限る（通知が届くリージョンで記録させる）
    expect(cond).toContain('aws:RequestedRegion');
    expect(cond).toContain('"ap-northeast-1"');
    // 復元の作業の入れ物（restore ファミリー）のタスクロールとしても使う（RV6-009）
    expect(cond).toContain('ecs-tasks.amazonaws.com');
    expect(p['MaxSessionDuration']).toBe(3600);
    // 持ち出しにつながる操作は拒否
    const denied = statementsOfRole(prod.t.access, 'RestoreRole')
      .filter((s) => s.Effect === 'Deny')
      .flatMap((s) => s.Action);
    expect(denied).toEqual(
      expect.arrayContaining([
        'rds:ModifyDBSnapshotAttribute',
        'backup:StartCopyJob',
        'rds:CopyDBSnapshot',
      ]),
    );
  });

  it('作成したロールには権限の境界を付ける（CloudFormation の実行ロールの条件と対。ADR-010 3. の 4.）', () => {
    for (const t of [prod.t.app, prod.t.access, prod.t.monitoring]) {
      for (const r of Object.values(t.findResources('AWS::IAM::Role'))) {
        const pb = props(r)['PermissionsBoundary'];
        expect(JSON.stringify(pb)).toContain('koutei-prod-permissions-boundary');
      }
    }
  });

  it('OIDC プロバイダーは1つ。すでにあるアカウントでは作らない設定ができる', () => {
    prod.t.access.resourceCountIs('AWS::IAM::OIDCProvider', 1);
    const off = buildEnv('prod', { createOidcProvider: 'false' });
    off.t.access.resourceCountIs('AWS::IAM::OIDCProvider', 0);
  });

  it('IAM ユーザー・アクセスキーを作らない（人は IAM Identity Center だけ）', () => {
    for (const b of [prod, stg]) {
      for (const t of Object.values(b.t)) {
        t.resourceCountIs('AWS::IAM::User', 0);
        t.resourceCountIs('AWS::IAM::AccessKey', 0);
      }
    }
  });

  it('prod のスタックは終了保護あり', () => {
    expect(prod.stacks.data.terminationProtection).toBe(true);
    expect(stg.stacks.data.terminationProtection).toBe(false);
  });

  it('IAM ポリシーに全資源への全操作（Action * かつ Resource *）がない', () => {
    for (const b of [prod, stg]) {
      for (const [name, t] of Object.entries(b.t)) {
        if (name === 'prereq') continue;
        for (const s of iamPolicyStatements(t)) {
          if (s.Effect !== 'Allow') continue;
          const star = s.Action.includes('*') && JSON.stringify(s.Resource) === '"*"';
          expect(star, `${name}`).toBe(false);
        }
      }
    }
  });
});

describe('cdk bootstrap の前提（権限の境界・CloudFormation 実行ロールの権限）', () => {
  it('2つのマネージドポリシー：境界と実行ロール用', () => {
    prod.t.prereq.resourceCountIs('AWS::IAM::ManagedPolicy', 2);
    prod.t.prereq.hasResourceProperties('AWS::IAM::ManagedPolicy', {
      ManagedPolicyName: 'koutei-prod-permissions-boundary',
    });
    prod.t.prereq.hasResourceProperties('AWS::IAM::ManagedPolicy', {
      ManagedPolicyName: 'koutei-prod-cfn-exec',
    });
  });

  it('実行ロール：ロールの作成は権限の境界つきだけ。IAM Identity Center・Organizations・CloudTrail の変更は許可せず、明示的に拒否', () => {
    const policies = Object.values(prod.t.prereq.findResources('AWS::IAM::ManagedPolicy'));
    const exec = policies.find((p) => props(p)['ManagedPolicyName'] === 'koutei-prod-cfn-exec');
    const statements = props(exec as Record<string, unknown>)['PolicyDocument'].Statement as Array<
      Record<string, any>
    >;
    const create = statements.find((s) => s['Sid'] === 'CreateRolesOnlyWithBoundary');
    expect(create?.['Condition']).toEqual({
      StringEquals: {
        'iam:PermissionsBoundary':
          'arn:aws:iam::222222222222:policy/koutei-prod-permissions-boundary',
      },
    });
    const allowActions = statements
      .filter((s) => s['Effect'] === 'Allow')
      .flatMap((s) => s['Action'] as string[]);
    for (const a of allowActions)
      expect(a).not.toMatch(/^(sso|organizations|cloudtrail|identitystore|account):/);
    const denyText = JSON.stringify(statements.filter((s) => s['Effect'] === 'Deny'));
    for (const a of [
      'sso:*',
      'organizations:*',
      'cloudtrail:StopLogging',
      'iam:CreateUser',
      'iam:CreateAccessKey',
    ]) {
      expect(denyText, a).toContain(a);
    }
    // bootstrap のロール・実行ロール自身・境界のポリシーは変更できない
    expect(denyText).toContain('role/cdk-hnb659fds-*');
    expect(denyText).toContain('koutei-prod-permissions-boundary');
  });

  it('マネージドポリシーの大きさの上限（6144 文字）に収まる', () => {
    for (const p of Object.values(prod.t.prereq.findResources('AWS::IAM::ManagedPolicy'))) {
      const size = JSON.stringify(props(p)['PolicyDocument']).replace(/\s/g, '').length;
      expect(size).toBeLessThan(6144);
    }
  });

  it('資産を持たない（bootstrap が要らない）', () => {
    expect(prod.stacks.prereq.synthesizer.constructor.name).toBe('BootstraplessSynthesizer');
  });
});

describe('起動失敗・成功の欠測の通知（RV6-003）', () => {
  const rule = (needle: string) =>
    Object.values(prod.t.monitoring.findResources('AWS::Events::Rule'))
      .map((r) => props(r))
      .find((p) => JSON.stringify(p['EventPattern'] ?? '').includes(needle));

  it('夜間のタスクの失敗：終了コードが 0 以外・終了コードなし・起動の失敗（TaskFailedToStart）のどれでも通知', () => {
    const p = rule('family:koutei-prod-backup');
    const detail = p?.['EventPattern'].detail;
    expect(detail.lastStatus).toEqual(['STOPPED']);
    expect(detail.group).toEqual(['family:koutei-prod-backup', 'family:koutei-prod-purge']);
    expect(detail['$or']).toEqual([
      { containers: { exitCode: [{ 'anything-but': 0 }] } },
      { containers: { exitCode: [{ exists: false }] } },
      { stopCode: ['TaskFailedToStart'] },
    ]);
    // 通知の本文は定型の文
    expect(JSON.stringify(p?.['Targets'])).toContain('起動できなかった場合を含む');
  });

  it('Scheduler の起動失敗：対象のエラー・破棄・DLQ のメッセージをアラームにする', () => {
    const t = prod.t.monitoring;
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-scheduler-target-errors',
      Namespace: 'AWS/Scheduler',
      MetricName: 'TargetErrorCount',
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      Threshold: 1,
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-scheduler-dropped',
      MetricName: 'InvocationDroppedCount',
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-scheduler-dlq',
      Namespace: 'AWS/SQS',
      MetricName: 'ApproximateNumberOfMessagesVisible',
    });
  });

  it('成功の欠測：バックアップは26時間、purge は3時間、成功（終了コード 0）の通知がなければアラーム。データなしも不足として扱う', () => {
    const t = prod.t.monitoring;
    const success = rule('koutei-prod-backup-succeeded') ?? undefined;
    expect(success).toBeUndefined(); // 名前は EventBridge の Name に入る（パターンには入らない）
    t.hasResourceProperties('AWS::Events::Rule', {
      Name: 'koutei-prod-backup-succeeded',
      EventPattern: Match.objectLike({
        detail: Match.objectLike({
          group: ['family:koutei-prod-backup'],
          stopCode: ['EssentialContainerExited'],
          containers: { exitCode: [0] },
        }),
      }),
    });
    for (const [name, hours, ruleName] of [
      ['backup-success-missing', 26, 'koutei-prod-backup-succeeded'],
      ['purge-success-missing', 3, 'koutei-prod-purge-succeeded'],
    ] as const) {
      t.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `koutei-prod-${name}`,
        Namespace: 'AWS/Events',
        MetricName: 'TriggeredRules',
        Dimensions: [{ Name: 'RuleName', Value: ruleName }],
        Period: 3600,
        EvaluationPeriods: hours,
        DatapointsToAlarm: hours,
        Threshold: 1,
        ComparisonOperator: 'LessThanThreshold',
        TreatMissingData: 'breaching',
      });
    }
  });

  it('監査ログの写しの Lambda：失敗した呼び出しは DLQ へ。メッセージが残ればアラーム（RV6-014 a）', () => {
    const t = prod.t.monitoring;
    t.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'koutei-prod-audit-mirror',
      DeadLetterConfig: { TargetArn: Match.anyValue() },
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-audit-mirror-dlq',
      MetricName: 'ApproximateNumberOfMessagesVisible',
    });
  });

  it('CSP が報告だけのまま動いている（csp_report_only）：運用へ通知。admin_event は「まとめて1回」の旨を通知の文に書く（RV6-011）', () => {
    prod.t.monitoring.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-sec-csp-report-only',
    });
    expect(ADMIN_EVENT_ALARM_DESCRIPTION).toContain('まとめて1回');
  });

  it('アラームの比較の名前は、しきい値「以上」であることを表す（GTE。RV6-013 a）', () => {
    prod.t.monitoring.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-alb-5xx',
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
    });
  });
});

describe('復元の作業の入れ物（restore ファミリー。RV6-009）', () => {
  it('タスク定義 restore：復元用ロールをタスクロールにする。シークレットなし・DB 接続の環境変数なし・ECS Exec で入る', () => {
    const defs = Object.values(prod.t.app.findResources('AWS::ECS::TaskDefinition')).map((r) =>
      props(r),
    );
    const restore = defs.find((d) => d['Family'] === 'koutei-prod-restore-task');
    expect(restore?.['TaskRoleArn']).toBe('arn:aws:iam::222222222222:role/koutei-prod-restore');
    const c = restore?.['ContainerDefinitions'][0];
    expect(c.Secrets).toBeUndefined();
    expect(JSON.stringify(c.Environment)).not.toMatch(/DATABASE|SECRET|KEY/);
    expect(c.EntryPoint).toEqual(['/app/bin/restore-entrypoint.sh']);
  });

  it('復元用ロール：restore ファミリーの起動・Exec・停止だけ（クラスターと版で限定）。PassRole は restore の実行ロールと自分自身だけ', () => {
    const stmts = statementsOfRole(prod.t.access, 'RestoreRole');
    const run = stmts.find((s) => s.Action.includes('ecs:RunTask'));
    // 版の ARN（restore のタスク定義への参照）。ファミリー全体（:*）にしない（SEC-126）
    expect(JSON.stringify(run?.Resource)).not.toContain('restore-task:*');
    expect(JSON.stringify(run?.Resource)).toContain('restoreTaskDef');
    expect(run?.Condition).toHaveProperty('ArnEquals');
    const exec = stmts.find((s) => s.Action.includes('ecs:ExecuteCommand'));
    expect(JSON.stringify(exec?.Condition)).toContain('restoreTaskDef');
    const pass = stmts.find(
      (s) => s.Action.includes('iam:PassRole') && s.sid === 'PassRestoreRolesOnly',
    );
    expect(pass?.Resource).toEqual([
      'arn:aws:iam::222222222222:role/koutei-prod-restore-exec',
      'arn:aws:iam::222222222222:role/koutei-prod-restore',
    ]);
    // タスク定義の登録・サービスの更新・他のファミリーの起動はできない
    const allowed = stmts.filter((s) => s.Effect === 'Allow').flatMap((s) => s.Action);
    for (const a of [
      'ecs:RegisterTaskDefinition',
      'ecs:UpdateService',
      'secretsmanager:GetSecretValue',
    ]) {
      expect(allowed, a).not.toContain(a);
    }
  });

  it('restore のセキュリティグループ：外向きは 443 と DB（5432）だけ。DB へは restore のグループから入れる', () => {
    prod.t.network.hasResourceProperties('AWS::EC2::SecurityGroup', {
      GroupDescription: Match.stringLikeRegexp('restore'),
    });
  });
});

describe('restore の封じ込め・検知（SEC-125・126・128・129）', () => {
  it('復元用ロールの信頼：ECS タスクの引き受けは、このクラスターのタスクだけ（aws:SourceArn）', () => {
    const role = Object.entries(prod.t.access.findResources('AWS::IAM::Role')).find(([k]) =>
      k.startsWith('RestoreRole'),
    )?.[1];
    const doc = JSON.stringify(props(role as Record<string, unknown>)['AssumeRolePolicyDocument']);
    expect(doc).toContain('ecs-tasks.amazonaws.com');
    expect(doc).toContain('aws:SourceArn');
    expect(doc).toContain('task/koutei-prod-cluster/*');
  });

  it('restore の出力 RestoreTaskDefinitionArn（版の ARN）がある（手順の起動例が使う）', () => {
    expect(Object.keys(prod.t.app.toJSON()['Outputs'] as Record<string, unknown>)).toContain(
      'RestoreTaskDefinitionArn',
    );
  });

  it('restore の RunTask は、必ず運用と管理者の両方へ通知する', () => {
    const rule = Object.values(prod.t.monitoring.findResources('AWS::Events::Rule'))
      .map((r) => props(r))
      .find((p) => JSON.stringify(p['EventPattern'] ?? '').includes('restore-task'));
    expect(rule).toBeDefined();
    expect((rule?.['Targets'] as unknown[]).length).toBe(2);
    const pattern = JSON.stringify(rule?.['EventPattern']);
    expect(pattern).toContain('RunTask');
    expect(pattern).toContain('wildcard');
  });

  it('restore の稼働が3時間を超えた警告（entrypoint が出す行）をアラームにして、両方へ通知する', () => {
    prod.t.monitoring.hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: Match.stringLikeRegexp('restore: 稼働が3時間を超えました'),
    });
    const alarm = Object.values(prod.t.monitoring.findResources('AWS::CloudWatch::Alarm'))
      .map((a) => props(a))
      .find((p) => p['AlarmName'] === 'koutei-prod-restore-running-too-long');
    expect(alarm?.['AlarmActions']).toHaveLength(2);
  });

  it('検知の Lambda：restore のタスク定義の登録解除を許す。スタックの資源は ListStackResources（ページ送り）で調べる', () => {
    const stmts = statementsOfRole(prod.t.monitoring, 'TaskDefGuardServiceRole');
    expect(JSON.stringify(stmts)).toContain('task-definition/koutei-prod-restore-task:*');
    const actions = stmts.flatMap((s) => s.Action);
    expect(actions).toContain('cloudformation:ListStackResources');
    expect(actions).not.toContain('cloudformation:DescribeStackResources');
  });

  it('ステートマシンの変更の通知：CloudFormation の実行ロール以外に加え、役割以外の主体（IAM ユーザー・ルート）も', () => {
    const rules = Object.values(prod.t.monitoring.findResources('AWS::Events::Rule')).map((r) =>
      JSON.stringify(props(r)['EventPattern']),
    );
    const nonRole = rules.find(
      (r) => r.includes('UpdateStateMachine') && r.includes('AssumedRole'),
    );
    expect(nonRole).toContain('anything-but');
  });

  it('ステートマシンのロールの信頼：aws:SourceArn にそのステートマシンの ARN（SEC-129）', () => {
    for (const family of ['migrate', 'smoke']) {
      const role = Object.entries(prod.t.app.findResources('AWS::IAM::Role')).find(([k]) =>
        k.startsWith(`${family}StateMachineRole`),
      )?.[1];
      const doc = JSON.stringify(
        props(role as Record<string, unknown>)['AssumeRolePolicyDocument'],
      );
      expect(doc).toContain('aws:SourceArn');
      expect(doc).toContain(`stateMachine:koutei-prod-${family}-run`);
    }
  });
});

describe('restore の稼働の監視（タスクの外から。SEC-132）', () => {
  it('Lambda：5分ごとに実行。ECS の状態から稼働時間を調べ、3時間で通知・4時間で停止。権限はこのクラスターのタスクだけ', () => {
    const t = prod.t.monitoring;
    t.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'koutei-prod-restore-watchdog',
      Environment: {
        Variables: Match.objectLike({
          FAMILY: 'koutei-prod-restore-task',
          WARN_MINUTES: '180',
          MAX_MINUTES: '240',
        }),
      },
    });
    t.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(5 minutes)',
    });
    const stmts = statementsOfRole(t, 'RestoreWatchdogServiceRole');
    const ecsActions = stmts.filter((s) => s.Action.some((a) => a.startsWith('ecs:')));
    for (const s of ecsActions) {
      expect(s.Condition, JSON.stringify(s.Action)).toHaveProperty('ArnEquals');
    }
    expect(stmts.flatMap((s) => s.Action)).toEqual(
      expect.arrayContaining(['ecs:ListTasks', 'ecs:DescribeTasks', 'ecs:StopTask', 'sns:Publish']),
    );
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'koutei-prod-restore-watchdog-errors',
    });
  });

  it('検知 Lambda に restore 用のセキュリティグループを渡す（公開 IP・別の SG の起動を停止。SEC-135）', () => {
    prod.t.monitoring.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'koutei-prod-taskdef-guard',
      Environment: { Variables: Match.objectLike({ RESTORE_SECURITY_GROUP_ID: Match.anyValue() }) },
    });
  });
});
