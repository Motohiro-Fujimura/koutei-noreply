import { Match } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildEnv, iamPolicyStatements, statementsOfRole, type Built } from './helpers.js';

let prod: Built;
let stg: Built;
beforeAll(() => {
  prod = buildEnv('prod', { buildId: '20261118-abcdef01234' });
  stg = buildEnv('stg');
});

interface TaskDefProps {
  Family: string;
  TaskRoleArn: unknown;
  ExecutionRoleArn: unknown;
  RuntimePlatform: { CpuArchitecture: string };
  ContainerDefinitions: Array<{
    Name: string;
    User: string;
    ReadonlyRootFilesystem: boolean;
    Environment?: Array<{ Name: string; Value: string }>;
    Secrets?: Array<{ Name: string }>;
    EntryPoint?: string[];
    Command?: string[];
    Image: unknown;
  }>;
}

function taskDefs(b: Built): Record<string, TaskDefProps> {
  const out: Record<string, TaskDefProps> = {};
  for (const r of Object.values(b.t.app.findResources('AWS::ECS::TaskDefinition'))) {
    const p = r['Properties'] as unknown as TaskDefProps;
    out[p.Family.replace(`${b.cfg.prefix}-`, '')] = p;
  }
  return out;
}

describe('ECS サービス・タスク定義', () => {
  it('app のサービス：ブルー/グリーン・ECS Exec 無効・公開 IP なし・2タスク（prod）／1タスク（stg）', () => {
    prod.t.app.hasResourceProperties('AWS::ECS::Service', {
      ServiceName: 'koutei-prod-app',
      DesiredCount: 2,
      EnableExecuteCommand: false,
      LaunchType: 'FARGATE',
      DeploymentConfiguration: Match.objectLike({ Strategy: 'BLUE_GREEN', BakeTimeInMinutes: 15 }),
      NetworkConfiguration: {
        AwsvpcConfiguration: Match.objectLike({ AssignPublicIp: 'DISABLED' }),
      },
    });
    stg.t.app.hasResourceProperties('AWS::ECS::Service', {
      DesiredCount: 1,
      EnableExecuteCommand: false,
    });
  });

  it('最初のデプロイ（イメージとシークレットの登録前）・stg の停止中は、タスク数を 0 にできる。タスク数不足のアラームは作らない', () => {
    const zero = buildEnv('prod', { buildId: 'b1-abcdef01234', desiredCount: '0' });
    zero.t.app.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 0 });
    const names = Object.values(zero.t.monitoring.findResources('AWS::CloudWatch::Alarm')).map(
      (a) => (a['Properties'] as { AlarmName: string }).AlarmName,
    );
    expect(names).not.toContain('koutei-prod-ecs-tasks-short');
    expect(() => buildEnv('prod', { buildId: 'b1-abcdef01234', desiredCount: '5' })).toThrow(
      /desiredCount/,
    );
  });

  it('ブルー/グリーンのテスト用リスナーのルールと、切り替え用の2つ目のターゲットグループが設定されている', () => {
    prod.t.app.hasResourceProperties('AWS::ECS::Service', {
      LoadBalancers: Match.arrayWith([
        Match.objectLike({
          ContainerName: 'app',
          ContainerPort: 3000,
          AdvancedConfiguration: Match.objectLike({
            AlternateTargetGroupArn: Match.anyValue(),
            ProductionListenerRule: Match.anyValue(),
            TestListenerRule: Match.anyValue(),
          }),
        }),
      ]),
    });
  });

  it('7つのファミリー（app・migrate・smoke・ops・backup・purge・restore）。ARM64・非 root', () => {
    const defs = taskDefs(prod);
    expect(Object.keys(defs).sort()).toEqual([
      'app',
      'backup',
      'migrate',
      'ops',
      'purge',
      'restore-task',
      'smoke',
    ]);
    for (const d of Object.values(defs)) {
      expect(d.RuntimePlatform.CpuArchitecture).toBe('ARM64');
      for (const c of d.ContainerDefinitions) expect(c.User).toBe('10001:10001');
    }
  });

  it('BUILD_ID を app（と smoke）のタスク定義に設定する（ADR-006・API 編 2.4）。秘密ではないので環境変数', () => {
    const app = taskDefs(prod)['app']?.ContainerDefinitions[0];
    const env = Object.fromEntries((app?.Environment ?? []).map((e) => [e.Name, e.Value]));
    expect(env['BUILD_ID']).toBe('20261118-abcdef01234');
    expect(Object.keys(env)).not.toContain('ENROLL_CODE_HMAC_KEY');
    expect(env['NODE_ENV']).toBe('production');
    // 本番の起動検査（config.ts）が求める明示の設定
    expect(env['PWNED_PASSWORDS_ENABLED']).toBe('true');
    expect(env['PWNED_PASSWORDS_URL']).toMatch(/^https:/);
    expect(env['ALLOWED_ORIGINS']).toBeUndefined();
    expect(env['TRUST_PROXY_HOPS']).toBe('1');
  });

  it('BUILD_ID が未設定・dev なら synth が失敗する（設定漏れでデプロイが通らない）', () => {
    expect(() => buildEnv('prod', { buildId: '' })).toThrow(/buildId/);
    expect(() => buildEnv('prod', { buildId: 'dev' })).toThrow(/dev/);
  });

  it('コンテナのイメージはダイジェストで固定（タグなし）', () => {
    for (const d of Object.values(taskDefs(prod))) {
      const image = JSON.stringify(d.ContainerDefinitions[0]?.Image);
      expect(image).toContain(`@sha256:${'0'.repeat(64)}`);
      expect(image).not.toContain(':latest');
    }
  });

  it('ルートファイルシステムは読み取り専用（ops・restore だけ例外：ECS Exec が書き込みを要する）', () => {
    for (const [family, d] of Object.entries(taskDefs(prod))) {
      expect(d.ContainerDefinitions[0]?.ReadonlyRootFilesystem, family).toBe(
        family !== 'ops' && family !== 'restore-task',
      );
    }
  });

  it('秘密の注入：app は4つ・migrate は app_owner の1つだけ・backup は app_backup だけ。ops・smoke は秘密なし（SEC-024）', () => {
    const defs = taskDefs(prod);
    const secretNames = (f: string) =>
      (defs[f]?.ContainerDefinitions[0]?.Secrets ?? []).map((s) => s.Name).sort();
    expect(secretNames('app')).toEqual([
      'DATABASE_URL',
      'ENROLL_CODE_HMAC_KEY',
      'LOGIN_KEY_HMAC_KEY',
      'TOTP_ENCRYPTION_KEYS',
    ]);
    expect(secretNames('migrate')).toEqual(['MIGRATION_DATABASE_URL']);
    expect(secretNames('backup')).toEqual(['BACKUP_DATABASE_URL']);
    expect(secretNames('purge')).toEqual(['DATABASE_URL']);
    expect(secretNames('ops')).toEqual([]);
    expect(secretNames('smoke')).toEqual([]);
  });

  it('すべてのファミリーの entryPoint・command は CDK が固定する（SEC-030・115。lib/jobs.ts が確定した値）', () => {
    const defs = taskDefs(prod);
    const get = (f: string) => defs[f]?.ContainerDefinitions[0];
    expect(get('migrate')?.EntryPoint).toEqual(['/app/bin/migrate-entrypoint.sh']);
    expect(get('migrate')?.Command).toEqual(['deploy']);
    expect(get('smoke')?.EntryPoint).toEqual(['/app/bin/smoke-entrypoint.sh']);
    expect(get('smoke')?.Command).toEqual(['run']);
    expect(get('backup')?.EntryPoint).toEqual(['/app/bin/backup-entrypoint.sh']);
    expect(get('backup')?.Command).toEqual(['backup']);
    expect(get('purge')?.EntryPoint).toEqual(['/app/bin/purge-entrypoint.sh']);
    expect(get('purge')?.Command).toEqual(['purge']);
    expect(get('app')?.EntryPoint).toEqual(['/app/bin/app-entrypoint.sh']);
    expect(get('ops')?.EntryPoint).toEqual(['/app/bin/ops-entrypoint.sh']);
    expect(get('restore-task')?.EntryPoint).toEqual(['/app/bin/restore-entrypoint.sh']);
    // 仮の値（sleep・node の直接指定）は残っていない
    for (const d of Object.values(defs)) {
      expect(d.ContainerDefinitions[0]?.EntryPoint?.[0]).toMatch(
        /^\/app\/bin\/[a-z]+-entrypoint\.sh$/,
      );
    }
  });

  it('ファミリーごとに別の実行ロール（7つ）。タスクロールは app 以外も別（restore は復元用ロール）', () => {
    const defs = Object.values(taskDefs(prod));
    expect(new Set(defs.map((d) => JSON.stringify(d.ExecutionRoleArn))).size).toBe(7);
    expect(new Set(defs.map((d) => JSON.stringify(d.TaskRoleArn))).size).toBe(7);
    const restore = taskDefs(prod)['restore-task'];
    expect(restore?.TaskRoleArn).toBe('arn:aws:iam::222222222222:role/koutei-prod-restore');
  });

  it('画面の配信（RV6-004）：app に WEB_DIST_DIR。RDS の CA の束（NODE_EXTRA_CA_CERTS。RV6-010）は DB に接続するタスクに設定', () => {
    const envOf = (f: string) =>
      Object.fromEntries(
        (taskDefs(prod)[f]?.ContainerDefinitions[0]?.Environment ?? []).map((e) => [
          e.Name,
          e.Value,
        ]),
      );
    expect(envOf('app')['WEB_DIST_DIR']).toBe('/app/web');
    for (const f of ['app', 'purge', 'ops']) {
      expect(envOf(f)['NODE_EXTRA_CA_CERTS'], f).toBe('/etc/ssl/certs/rds-global-bundle.pem');
    }
    // ops に鍵を渡さない（SEC-107）：HMAC 鍵の環境変数・シークレットがない
    expect(JSON.stringify(taskDefs(prod)['ops'])).not.toContain('ENROLL_CODE_HMAC_KEY');
    // TOTP の鍵 ID はコンテキストで変えられる（RV6-013 c）
    const t2 = buildEnv('prod', { totpEncryptionKeyId: '2' });
    const e2 = Object.values(t2.t.app.findResources('AWS::ECS::TaskDefinition'))
      .map((r) => (r['Properties'] as unknown as TaskDefProps).ContainerDefinitions[0])
      .find((c) => c?.Name === 'app')?.Environment;
    expect(e2?.find((e) => e.Name === 'TOTP_ENCRYPTION_KEY_ID')?.Value).toBe('2');
  });

  it('smoke：独自ドメインの 8443 へ。期待するビルド ID は jobsBuildId（RV7-010）', () => {
    const b = buildEnv('prod', {
      appBuildId: 'app-1-abcdef01234',
      jobsBuildId: 'jobs-2-abcdef01234',
    });
    const env = (f: string) =>
      Object.fromEntries(
        (taskDefs(b)[f]?.ContainerDefinitions[0]?.Environment ?? []).map((e) => [e.Name, e.Value]),
      );
    expect(env('smoke')['SMOKE_BASE_URL']).toBe('https://koutei.example.invalid:8443');
    expect(env('smoke')['BUILD_ID']).toBe('jobs-2-abcdef01234');
    expect(env('app')['BUILD_ID']).toBe('app-1-abcdef01234');
  });

  it('スケジューラーの起動失敗の送り先（DLQ）：3つのスケジュールすべてに設定。ロールは DLQ への送信だけを追加で持つ（RV6-003）', () => {
    for (const s of Object.values(prod.t.app.findResources('AWS::Scheduler::Schedule'))) {
      const target = (s['Properties'] as Record<string, any>)['Target'];
      expect(JSON.stringify(target['DeadLetterConfig'])).toContain('SchedulerDlq');
    }
    prod.t.app.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'koutei-prod-scheduler-dlq',
      SqsManagedSseEnabled: true,
    });
  });

  it('シークレットを読めるのは app・migrate・backup・purge の実行ロールだけ。タスクロールは誰も読めない', () => {
    const stmts = iamPolicyStatements(prod.t.app).filter((s) =>
      s.Action.includes('secretsmanager:GetSecretValue'),
    );
    expect(stmts.length).toBeGreaterThan(0);
    for (const s of stmts) {
      for (const r of s.roles) {
        expect(r).toMatch(/^(app|migrate|backup|purge)ExecRole/);
      }
    }
    for (const s of iamPolicyStatements(prod.t.app)) {
      if (s.roles.some((r) => /TaskRole/.test(r))) {
        expect(s.Action.join(',')).not.toContain('secretsmanager');
        expect(s.Action.join(',')).not.toContain('kms:');
      }
    }
  });

  it('ops のタスクロール：ECS Exec の最小権限だけ。rds-db:connect・シークレット・鍵を持たない（SEC-024・029）', () => {
    const actions = statementsOfRole(prod.t.app, 'opsTaskRole').flatMap((s) => s.Action);
    expect(actions).toContain('ssmmessages:OpenDataChannel');
    for (const a of actions) {
      expect(a).not.toMatch(/^(rds-db|secretsmanager|kms|s3):/);
    }
    // ops 以外のタスクロールは ECS Exec の権限を持たない（Exec は使えない）
    for (const f of ['app', 'migrate', 'smoke', 'backup', 'purge']) {
      const a = statementsOfRole(prod.t.app, `${f}TaskRole`).flatMap((s) => s.Action);
      expect(a.join(','), f).not.toContain('ssmmessages');
    }
  });

  it('app のタスクロールは何も持たない（AWS の API を呼ばない。監査ログの写しは MonitoringStack の Lambda が書く）', () => {
    expect(statementsOfRole(prod.t.app, 'appTaskRole')).toEqual([]);
    expect(statementsOfRole(prod.t.app, 'migrateTaskRole')).toEqual([]);
    expect(statementsOfRole(prod.t.app, 'smokeTaskRole')).toEqual([]);
  });

  it('ops：接続先（パスワードなし）だけを環境変数で渡す。パスワードは運用担当者の IAM 認証のトークン（SEC-024）', () => {
    const ops = taskDefs(prod)['ops']?.ContainerDefinitions[0];
    const url = JSON.stringify(ops?.Environment?.find((e) => e.Name === 'OPS_DATABASE_URL'));
    expect(url).toContain('postgresql://app_ops@');
    expect(url).toContain('sslmode=verify-full'); // RDS の証明書を検証する指定を明示（RV6-020 b）
    expect(url).not.toMatch(/app_ops:/);
  });

  it('backup のタスクロール：大阪のバケットへの書き込みだけ（読み取りなし）', () => {
    const actions = statementsOfRole(prod.t.app, 'backupTaskRole').flatMap((s) => s.Action);
    expect(actions.sort()).toEqual(['s3:AbortMultipartUpload', 's3:PutObject']);
  });

  it('ECS Exec の記録は専用のロググループ（鍵つき）に残す（SEC-028）', () => {
    prod.t.app.hasResourceProperties('AWS::ECS::Cluster', {
      ClusterName: 'koutei-prod-cluster',
      Configuration: {
        ExecuteCommandConfiguration: Match.objectLike({
          Logging: 'OVERRIDE',
          LogConfiguration: Match.objectLike({ CloudWatchEncryptionEnabled: true }),
        }),
      },
      ClusterSettings: [{ Name: 'containerInsights', Value: 'enabled' }],
    });
  });

  it('ログ：app・一時タスクは 90 日（NFR-013）', () => {
    prod.t.app.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/koutei-prod/app',
      RetentionInDays: 90,
    });
    prod.t.app.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/koutei-prod/jobs',
      RetentionInDays: 90,
    });
  });

  it('ECR：タグの上書き禁止・push 時のスキャン・Retain（SEC-038）', () => {
    prod.t.app.hasResource('AWS::ECR::Repository', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({
        ImageTagMutability: 'IMMUTABLE',
        ImageScanningConfiguration: { ScanOnPush: true },
      }),
    });
  });
});

describe('ALB（入口）', () => {
  it('インターネット向けの ALB は1つ。無効なヘッダーの破棄・desync の緩和・アクセスログ・削除保護（SEC-034）', () => {
    prod.t.app.resourceCountIs('AWS::ElasticLoadBalancingV2::LoadBalancer', 1);
    prod.t.app.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', {
      Scheme: 'internet-facing',
      Type: 'application',
    });
    // 属性の並びは問わず、それぞれを確かめる
    const attrs = Object.values(
      prod.t.app.findResources('AWS::ElasticLoadBalancingV2::LoadBalancer'),
    )[0]?.['Properties'] as {
      LoadBalancerAttributes: Array<{ Key: string; Value: string }>;
    };
    const get = (k: string) => attrs.LoadBalancerAttributes.find((a) => a.Key === k)?.Value;
    expect(get('routing.http.drop_invalid_header_fields.enabled')).toBe('true');
    expect(get('routing.http.desync_mitigation_mode')).toBe('strictest');
    expect(get('deletion_protection.enabled')).toBe('true');
    expect(get('access_logs.s3.enabled')).toBe('true');
    const stgAttrs = Object.values(
      stg.t.app.findResources('AWS::ElasticLoadBalancingV2::LoadBalancer'),
    )[0]?.['Properties'] as {
      LoadBalancerAttributes: Array<{ Key: string; Value: string }>;
    };
    expect(
      stgAttrs.LoadBalancerAttributes.find((a) => a.Key === 'deletion_protection.enabled')?.Value,
    ).toBe('false');
  });

  it('リスナー：80 は HTTPS への 301 だけ。443 は TLS 1.2 以上で、独自ドメイン以外は独自ドメインへ 301', () => {
    const listeners = Object.values(
      prod.t.app.findResources('AWS::ElasticLoadBalancingV2::Listener'),
    ).map((l) => l['Properties'] as Record<string, unknown>);
    const byPort = (port: number) => listeners.find((l) => l['Port'] === port);
    expect(byPort(80)?.['DefaultActions']).toEqual([
      {
        Type: 'redirect',
        RedirectConfig: { Port: '443', Protocol: 'HTTPS', StatusCode: 'HTTP_301' },
      },
    ]);
    const https = byPort(443);
    expect(https?.['Protocol']).toBe('HTTPS');
    expect(String(https?.['SslPolicy'])).toMatch(/TLS13-1-2|TLS-1-2/);
    expect(JSON.stringify(https?.['DefaultActions'])).toContain('koutei.example.invalid');
    expect(JSON.stringify(https?.['DefaultActions'])).toContain('HTTP_301');
    // HTTP のまま転送するリスナーがない
    for (const l of listeners) {
      if (l['Port'] !== 80) expect(l['Protocol']).toBe('HTTPS');
    }
  });

  it('443 のルール：ホストヘッダーが独自ドメインのときだけアプリへ転送', () => {
    prod.t.app.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
      Priority: 10,
      Conditions: [
        { Field: 'host-header', HostHeaderConfig: { Values: ['koutei.example.invalid'] } },
      ],
    });
  });

  it('テスト用リスナー（8443）：既定は 404。転送は専用のルールだけ。セキュリティグループで制限（ADR-010 1.）', () => {
    prod.t.app.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Port: 8443,
      Protocol: 'HTTPS',
      DefaultActions: [
        Match.objectLike({
          Type: 'fixed-response',
          FixedResponseConfig: Match.objectLike({ StatusCode: '404' }),
        }),
      ],
    });
  });

  it('ターゲットグループ：/healthz で正常性確認。2つ（ブルー・グリーン）', () => {
    prod.t.app.resourceCountIs('AWS::ElasticLoadBalancingV2::TargetGroup', 2);
    prod.t.app.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      HealthCheckPath: '/healthz',
      Port: 3000,
      TargetType: 'ip',
    });
  });

  it('ALB のアクセスログのバケット：公開なし・TLS 必須・1年・読めるのは ProdAudit だけ', () => {
    prod.t.app.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: 'koutei-prod-alb-logs-222222222222',
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      LifecycleConfiguration: {
        Rules: [Match.objectLike({ ExpirationInDays: 365, Status: 'Enabled' })],
      },
    });
    const policy = JSON.stringify(Object.values(prod.t.app.findResources('AWS::S3::BucketPolicy')));
    expect(policy).toContain('aws:SecureTransport');
    expect(policy).toContain('AWSReservedSSO_ProdAudit_*');
  });

  it('SEC-034（判断待ち）：WAF は既定でオフ。オンにするとマネージドルールとログインの回数制限が付く', () => {
    prod.t.app.resourceCountIs('AWS::WAFv2::WebACL', 0);
    const on = buildEnv('prod', { buildId: 'b1-abcdef01234', wafEnabled: 'true' });
    on.t.app.hasResourceProperties('AWS::WAFv2::WebACL', {
      Rules: Match.arrayWith([Match.objectLike({ Name: 'LoginRateLimit' })]),
    });
    on.t.app.resourceCountIs('AWS::WAFv2::WebACLAssociation', 1);
  });

  it('ホストゾーンを渡したときだけ Route 53 の A レコード（別名）を作る', () => {
    prod.t.app.resourceCountIs('AWS::Route53::RecordSet', 0);
    const withZone = buildEnv('prod', {
      buildId: 'b1-abcdef01234',
      hostedZoneId: 'Z0000000EXAMPLE',
      hostedZoneName: 'example.invalid',
    });
    withZone.t.app.resourceCountIs('AWS::Route53::RecordSet', 1);
  });
});

describe('定期処理（EventBridge Scheduler）', () => {
  it('23:30 論理バックアップ・02:00 削除・毎時の期限切れ削除。日本時間・再試行なし・Exec 無効・公開 IP なし', () => {
    const schedules = Object.values(prod.t.app.findResources('AWS::Scheduler::Schedule')).map(
      (s) => s['Properties'] as Record<string, unknown>,
    );
    expect(schedules).toHaveLength(3);
    const exprs = schedules.map((s) => s['ScheduleExpression']).sort();
    expect(exprs).toEqual(['cron(0 2 * * ? *)', 'cron(30 23 * * ? *)', 'cron(5 * * * ? *)']);
    for (const s of schedules) {
      expect(s['ScheduleExpressionTimezone']).toBe('Asia/Tokyo');
      const target = s['Target'] as {
        RetryPolicy: { MaximumRetryAttempts: number };
        EcsParameters: {
          EnableECSManagedTags?: boolean;
          EnableExecuteCommand: boolean;
          NetworkConfiguration: { AwsvpcConfiguration: { AssignPublicIp: string } };
        };
      };
      expect(target.RetryPolicy.MaximumRetryAttempts).toBe(0);
      expect(target.EcsParameters.EnableExecuteCommand).toBe(false);
      expect(target.EcsParameters.NetworkConfiguration.AwsvpcConfiguration.AssignPublicIp).toBe(
        'DISABLED',
      );
    }
  });

  it('スケジューラーのロールは backup・purge のタスクの RunTask と、そのロールの PassRole だけ', () => {
    const stmts = statementsOfRole(prod.t.app, 'SchedulerRole');
    const actions = stmts.flatMap((s) => s.Action).sort();
    expect(new Set(actions)).toEqual(new Set(['ecs:RunTask', 'iam:PassRole', 'sqs:SendMessage']));
    expect(JSON.stringify(stmts)).not.toContain('migrate');
    expect(JSON.stringify(stmts)).not.toContain('-ops-');
  });
});
