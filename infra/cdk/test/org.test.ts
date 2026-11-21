import { Match } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildEnvConfig } from '../lib/config.js';
import {
  auditLogGroupArns,
  cfnExecutionPolicy,
  LOG_READ_ACTIONS,
  permissionSets,
  prodAuditPolicy,
  prodOpsPolicy,
  prodRestorePolicy,
  prodViewPolicy,
  scpBlockDataExfiltration,
  scpProtectSecurityServices,
  scpRegionRestriction,
  type PolicyJson,
  type PolicyStatementJson,
} from '../lib/policies.js';
import { buildOrg, TEST_CTX } from './helpers.js';

const prod = buildEnvConfig('prod', TEST_CTX);
const stg = buildEnvConfig('stg', TEST_CTX);

const allow = (p: PolicyJson): PolicyStatementJson[] =>
  p.Statement.filter((s) => s.Effect === 'Allow');
const deny = (p: PolicyJson): PolicyStatementJson[] =>
  p.Statement.filter((s) => s.Effect === 'Deny');
const allowedActions = (p: PolicyJson): string[] => allow(p).flatMap((s) => s.Action ?? []);
const deniedActions = (p: PolicyJson): string[] => deny(p).flatMap((s) => s.Action ?? []);

describe('許可セット（ADR-010 4.・SEC-029・031・035・036）', () => {
  let org: ReturnType<typeof buildOrg>;
  beforeAll(() => {
    org = buildOrg();
  });

  it('6つの許可セット：ProdView・StgDeveloper・ProdOps・ProdRestore・ProdAudit・BreakGlass', () => {
    org.management.resourceCountIs('AWS::SSO::PermissionSet', 6);
    for (const name of [
      'ProdView',
      'StgDeveloper',
      'ProdOps',
      'ProdRestore',
      'ProdAudit',
      'BreakGlass',
    ]) {
      org.management.hasResourceProperties('AWS::SSO::PermissionSet', { Name: name });
    }
  });

  it('割り当て（Assignment）は作らない（承認者が作業の間だけ割り当て、終わったら外す。手順書で記録）', () => {
    org.management.resourceCountIs('AWS::SSO::Assignment', 0);
  });

  it('セッションの長さ：ProdOps・ProdRestore・BreakGlass は1時間（ADR-010）', () => {
    for (const name of ['ProdOps', 'ProdRestore', 'BreakGlass']) {
      org.management.hasResourceProperties('AWS::SSO::PermissionSet', {
        Name: name,
        SessionDuration: 'PT1H',
      });
    }
  });

  it('ProdView は AWS 管理の ReadOnlyAccess を使わず、ViewOnlyAccess だけ（SEC-031）', () => {
    org.management.hasResourceProperties('AWS::SSO::PermissionSet', {
      Name: 'ProdView',
      ManagedPolicies: ['arn:aws:iam::aws:policy/job-function/ViewOnlyAccess'],
    });
    const text = JSON.stringify(org.management.toJSON());
    expect(text).not.toContain('policy/ReadOnlyAccess');
  });

  it('インラインポリシーは CloudFormation の上限（10240 文字）に収まる', () => {
    for (const def of permissionSets(prod, stg)) {
      const size = JSON.stringify(def.inlinePolicy).length;
      expect(size, def.name).toBeLessThan(10240);
    }
  });

  it('ProdView：S3 の中身・監査系ログ・鍵の復号・秘密・復元・検知の変更を拒否。アプリのロググループだけ読める', () => {
    const p = prodViewPolicy(prod);
    const denied = deniedActions(p);
    for (const a of [
      's3:GetObject',
      'kms:Decrypt',
      'secretsmanager:GetSecretValue',
      'backup:StartRestoreJob',
      'rds:RestoreDBInstanceToPointInTime',
      'rds:ModifyDBSnapshotAttribute',
      'events:PutRule',
      'lambda:UpdateFunctionCode',
      ...LOG_READ_ACTIONS,
    ]) {
      expect(denied, a).toContain(a);
    }
    const logAllow = allow(p).find((s) => s.Sid === 'ReadAppLogGroup');
    expect(JSON.stringify(logAllow?.Resource)).toContain('/koutei-prod/app');
    expect(JSON.stringify(logAllow?.Resource)).not.toContain('/audit');
    expect(JSON.stringify(logAllow?.Resource)).not.toContain('ecs-exec');
    expect(JSON.stringify(logAllow?.Resource)).not.toContain('postgresql');
  });

  it('監査系のロググループ（pgaudit・ECS Exec の記録・監査ログの写し）の読み出しの経路を、ProdView・ProdOps で拒否（SEC-036）', () => {
    for (const p of [prodViewPolicy(prod), prodOpsPolicy(prod)]) {
      const s = deny(p).find((d) => d.Sid === 'DenyAuditLogReads');
      expect(s?.Action).toEqual(LOG_READ_ACTIONS);
      for (const a of [
        'logs:GetLogRecord',
        'logs:StartLiveTail',
        'logs:CreateExportTask',
        'logs:PutSubscriptionFilter',
      ]) {
        expect(s?.Action).toContain(a);
      }
      const res = JSON.stringify(s?.Resource);
      expect(res).toContain('/koutei-prod/audit');
      expect(res).toContain('/koutei-prod/ecs-exec');
      expect(res).toContain('/aws/rds/instance/koutei-prod-db/postgresql');
    }
    expect(auditLogGroupArns(prod)).toHaveLength(6);
  });

  it('ProdOps：RunTask・ECS Exec・PassRole は ops だけ。rds-db:connect は app_ops・app_bootstrap だけ（SEC-029）', () => {
    const p = prodOpsPolicy(prod);
    const get = (sid: string) => p.Statement.find((s) => s.Sid === sid);
    expect(JSON.stringify(get('RunOpsTaskOnly')?.Resource)).toContain(
      'task-definition/koutei-prod-ops:*',
    );
    expect(JSON.stringify(get('ExecOpsTaskOnly')?.Condition)).toContain(
      'task-definition/koutei-prod-ops:*',
    );
    expect(JSON.stringify(get('ExecOpsTaskOnly')?.Condition)).toContain(
      'cluster/koutei-prod-cluster',
    );
    expect(get('PassOpsRolesOnly')?.Resource).toEqual([
      'arn:aws:iam::222222222222:role/koutei-prod-ops-exec',
      'arn:aws:iam::222222222222:role/koutei-prod-ops-task',
    ]);
    // DbiResourceId が未指定（最初のデプロイ）の間は *。データ層のデプロイの後に指定して1つの DB に限る（SEC-119）
    expect(get('ConnectAsOpsDbUsersOnly')?.Resource).toEqual([
      'arn:aws:rds-db:ap-northeast-1:222222222222:dbuser:*/app_ops',
      'arn:aws:rds-db:ap-northeast-1:222222222222:dbuser:*/app_bootstrap',
    ]);
    const limited = prodOpsPolicy({ ...prod, dbResourceId: 'db-ABCDEFGHIJKLMNOPQRSTUVWXYZ' });
    expect(limited.Statement.find((s) => s.Sid === 'ConnectAsOpsDbUsersOnly')?.Resource).toEqual([
      'arn:aws:rds-db:ap-northeast-1:222222222222:dbuser:db-ABCDEFGHIJKLMNOPQRSTUVWXYZ/app_ops',
      'arn:aws:rds-db:ap-northeast-1:222222222222:dbuser:db-ABCDEFGHIJKLMNOPQRSTUVWXYZ/app_bootstrap',
    ]);
    // 許可する操作に、タスク定義の登録・サービスの更新・秘密・鍵・復元・S3 の読み取りがない
    const allowed = allowedActions(p);
    for (const a of allowed) {
      expect(a).not.toMatch(
        /RegisterTaskDefinition|UpdateService|secretsmanager|^kms:|^s3:|Restore|^backup:|^iam:(?!PassRole)/,
      );
    }
    for (const a of [
      'ecs:RegisterTaskDefinition',
      'ecs:UpdateService',
      'kms:Encrypt',
      'sts:AssumeRole',
    ]) {
      expect(deniedActions(p), a).toContain(a);
    }
    expect(deniedActions(p)).toEqual(
      expect.arrayContaining(['secretsmanager:GetSecretValue', 'kms:Decrypt', 's3:GetObject']),
    );
  });

  it('ProdOps：復元の権限・復元用ロールの引き受け・持ち出しにつながる操作を持たない（SEC-035 ①）', () => {
    const p = prodOpsPolicy(prod);
    const denied = deniedActions(p);
    for (const a of [
      'backup:StartRestoreJob',
      'backup:StartCopyJob',
      'rds:RestoreDBInstanceToPointInTime',
      'rds:RestoreDBInstanceFromDBSnapshot',
      'rds:ModifyDBSnapshotAttribute',
      'rds:CopyDBSnapshot',
      'sts:AssumeRole',
    ]) {
      expect(denied, a).toContain(a);
    }
    expect(allowedActions(p).some((a) => /restore|backup|assumerole/i.test(a))).toBe(false);
    const assume = deny(p).find((s) => s.Sid === 'DenyAssumeRestoreRole');
    expect(assume?.Resource).toBe('arn:aws:iam::222222222222:role/koutei-prod-restore');
  });

  it('ProdOps：検知の仕組み（EventBridge・Lambda・SNS）を変更できない（SEC-037）', () => {
    const denied = deniedActions(prodOpsPolicy(prod));
    for (const a of [
      'events:PutRule',
      'events:DeleteRule',
      'events:DisableRule',
      'events:RemoveTargets',
      'lambda:UpdateFunctionCode',
      'sns:Unsubscribe',
      'sns:SetTopicAttributes',
    ]) {
      expect(denied, a).toContain(a);
    }
  });

  it('ProdOps：セキュリティグループの受信の追加・取り消しの権限を持たず、明示的に拒否する（SEC-112。許可元の変更は CDK のコンテキスト・/32 だけ）', () => {
    const p = prodOpsPolicy(prod);
    expect(p.Statement.find((x) => x.Sid === 'TestListenerAllowlistOnly')).toBeUndefined();
    expect(allowedActions(p).some((a) => a.startsWith('ec2:'))).toBe(false);
    expect(deniedActions(p)).toEqual(
      expect.arrayContaining(['ec2:AuthorizeSecurityGroup*', 'ec2:RevokeSecurityGroup*']),
    );
  });

  it('ProdView・ProdOps・ProdRestore：RDS のログファイル・Performance Insights を API で直接読めない（SEC-117）', () => {
    for (const p of [prodViewPolicy(prod), prodOpsPolicy(prod), prodRestorePolicy(prod)]) {
      expect(deniedActions(p)).toEqual(
        expect.arrayContaining([
          'rds:DownloadDBLogFilePortion',
          'rds:DownloadCompleteDBLogFile',
          'pi:*',
        ]),
      );
    }
  });

  it('CloudFormation の実行ロール：ロールの変更はこのシステムの名前だけ。OrganizationAccountAccessRole は変更できない（SEC-109）', () => {
    const p = cfnExecutionPolicy(prod);
    const manage = p.Statement.filter(
      (s) => s.Effect === 'Allow' && s.Action?.some((a) => a.startsWith('iam:') && /Role/.test(a)),
    );
    for (const s of manage.filter((x) => x.Sid !== 'ServiceLinkedRoles')) {
      const res = JSON.stringify(s.Resource);
      expect(res, s.Sid).not.toBe('"*"');
      expect(res, s.Sid).not.toContain('role/*"');
    }
    expect(JSON.stringify(manage)).toContain('role/koutei-prod-*');
    expect(JSON.stringify(manage)).toContain('role/gha-release-prod');
    const guard = p.Statement.find((s) => s.Sid === 'DenyTouchingBootstrapAndGuardrails');
    expect(JSON.stringify(guard?.Resource)).toContain('role/OrganizationAccountAccessRole');
    // 信頼ポリシー・権限の変更は、境界が付いたロールだけ
    const bounded = p.Statement.find((s) => s.Sid === 'ChangeBoundedRolesOnly');
    expect(bounded?.Condition).toEqual({
      StringEquals: {
        'iam:PermissionsBoundary':
          'arn:aws:iam::222222222222:policy/koutei-prod-permissions-boundary',
      },
    });
    // Step Functions・SQS（migrate・smoke の起動と DLQ）を作れる
    expect(JSON.stringify(p.Statement[0]?.Action)).toContain('states:*');
    expect(JSON.stringify(p.Statement[0]?.Action)).toContain('sqs:*');
  });

  it('SCP：OrganizationAccountAccessRole の変更の禁止、GuardDuty の更新・削除は CloudFormation の実行ロールだけ（SEC-109・RV6-008）', () => {
    const p = scpProtectSecurityServices();
    const org = p.Statement.find((s) => s.Sid === 'DenyChangingOrganizationAccessRole');
    expect(org?.Resource).toBe('arn:aws:iam::*:role/OrganizationAccountAccessRole');
    const unconditional = p.Statement.find((s) => s.Sid === 'DenyStoppingAuditServices');
    expect(unconditional?.Action).not.toContain('guardduty:UpdateDetector');
    expect(unconditional?.Action).not.toContain('guardduty:DeleteDetector');
    const gd = p.Statement.find((s) => s.Sid === 'DenyChangingGuardDutyDetectorExceptCfnExec');
    expect(gd?.Action).toEqual(['guardduty:DeleteDetector', 'guardduty:UpdateDetector']);
    expect(gd?.Condition).toEqual({
      StringNotLike: { 'aws:PrincipalArn': 'arn:aws:iam::*:role/cdk-*-cfn-exec-role-*' },
    });
  });

  it('ProdRestore（SEC-035）：復元用ロールの引き受けだけ。復元の操作そのものは持たない', () => {
    const p = prodRestorePolicy(prod);
    const assume = allow(p).find((s) => s.Action?.includes('sts:AssumeRole'));
    expect(assume?.Resource).toBe('arn:aws:iam::222222222222:role/koutei-prod-restore');
    expect(
      allowedActions(p).filter(
        (a) =>
          !a.startsWith('cloudwatch:') &&
          !a.startsWith('ecs:') &&
          !a.startsWith('rds:') &&
          !a.startsWith('elasticloadbalancing:') &&
          a !== 'sts:AssumeRole',
      ),
    ).toEqual([]);
  });

  it('ProdAudit：監査系のロググループ・ALB のログ・証跡の読み取りだけ。変更はすべて拒否（SEC-031・036）', () => {
    const p = prodAuditPolicy(prod);
    const logs = allow(p).find((s) => s.Sid === 'ReadAuditLogGroups');
    expect(JSON.stringify(logs?.Resource)).toContain('/koutei-prod/audit');
    const writes = deny(p)[0];
    for (const a of [
      'ecs:*',
      'rds:*',
      'iam:*',
      'secretsmanager:*',
      'backup:*',
      's3:Put*',
      'backup:StartRestoreJob',
    ]) {
      expect(writes?.Action, a).toContain(a);
    }
    expect(allowedActions(p).some((a) => /^(ecs|rds|iam|secretsmanager|backup):/.test(a))).toBe(
      false,
    );
  });

  it('StgDeveloper は stg のアカウントだけ・BreakGlass は管理者権限（SCP の禁止は残る）', () => {
    const defs = permissionSets(prod, stg);
    expect(defs.find((d) => d.name === 'StgDeveloper')?.targetAccount).toBe('stg');
    expect(defs.find((d) => d.name === 'BreakGlass')?.managedPolicies).toEqual([
      'arn:aws:iam::aws:policy/AdministratorAccess',
    ]);
    // 本番を指す ARN を持たない（アカウント分離）
    expect(JSON.stringify(defs.find((d) => d.name === 'StgDeveloper')?.inlinePolicy)).not.toContain(
      '222222222222',
    );
  });
});

describe('SCP（組織全体の禁止事項。ADR-010 4.・SEC-034・035）', () => {
  it('3つの SCP を作り、対象は設定の OU（コードに ID を書かない）', () => {
    const org = buildOrg();
    org.management.resourceCountIs('AWS::Organizations::Policy', 3);
    org.management.hasResourceProperties('AWS::Organizations::Policy', {
      Type: 'SERVICE_CONTROL_POLICY',
      TargetIds: ['ou-0000-00000000'],
    });
  });

  it('各 SCP は 5120 文字の上限に収まる', () => {
    for (const p of [
      scpRegionRestriction(),
      scpProtectSecurityServices(),
      scpBlockDataExfiltration(['111111111111', '222222222222']),
    ]) {
      expect(JSON.stringify(p).length).toBeLessThan(5120);
    }
  });

  it('東京・大阪以外のリージョンでの操作を禁止（NFR-025）。グローバルサービスだけ除く', () => {
    const s = scpRegionRestriction().Statement[0];
    expect(s?.Effect).toBe('Deny');
    expect(s?.Condition).toEqual({
      StringNotEquals: { 'aws:RequestedRegion': ['ap-northeast-1', 'ap-northeast-3'] },
    });
    expect(s?.NotAction).toEqual(
      expect.arrayContaining(['iam:*', 'organizations:*', 'sts:*', 'route53:*', 'cloudfront:*']),
    );
    expect(s?.NotAction).not.toContain('ec2:*');
  });

  it('CloudTrail・GuardDuty・Config の停止・削除、組織からの離脱、ルートユーザー、S3 の公開ブロック解除、IAM ユーザーの作成を禁止', () => {
    const p = scpProtectSecurityServices();
    const actions = deniedActions(p);
    for (const a of [
      'cloudtrail:StopLogging',
      'cloudtrail:DeleteTrail',
      'guardduty:DeleteDetector',
      'config:StopConfigurationRecorder',
      'organizations:LeaveOrganization',
      's3:PutAccountPublicAccessBlock',
      'iam:CreateUser',
      'iam:CreateAccessKey',
    ]) {
      expect(actions, a).toContain(a);
    }
    const root = p.Statement.find((s) => s.Sid === 'DenyRootUser');
    expect(root?.Action).toEqual(['*']);
    expect(root?.Condition).toEqual({ StringLike: { 'aws:PrincipalArn': 'arn:aws:iam::*:root' } });
  });

  it('SEC-035 ③：スナップショットの共有・AWS Backup のコピーを、このシステムのボールト以外へは禁止', () => {
    const p = scpBlockDataExfiltration(['111111111111', '222222222222']);
    const share = p.Statement.find((s) => s.Sid === 'DenySnapshotSharing');
    expect(share?.Action).toEqual(
      expect.arrayContaining([
        'rds:ModifyDBSnapshotAttribute',
        'ec2:ModifySnapshotAttribute',
        'rds:StartExportTask',
      ]),
    );
    const copy = p.Statement.find((s) => s.Sid === 'DenyBackupCopyOutsideOsakaVaults');
    expect(copy?.Action).toEqual(['backup:StartCopyJob']);
    // StartCopyJob の資源はコピー元の復旧ポイントなので、コピー先は条件キー backup:CopyTargets で判定する（SEC-118）
    expect(copy?.NotResource).toBeUndefined();
    expect(copy?.Resource).toBe('*');
    expect(copy?.Condition).toEqual({
      'ForAnyValue:ArnNotLike': {
        'backup:CopyTargets': [
          'arn:aws:backup:ap-northeast-3:111111111111:backup-vault:koutei-*',
          'arn:aws:backup:ap-northeast-1:111111111111:backup-vault:koutei-*',
          'arn:aws:backup:ap-northeast-3:222222222222:backup-vault:koutei-*',
          'arn:aws:backup:ap-northeast-1:222222222222:backup-vault:koutei-*',
        ],
      },
    });
  });
});

describe('組織の証跡・ログアーカイブ（SEC-034）', () => {
  it('組織の証跡：全リージョン・ファイルの検証あり。保存先はログアーカイブのアカウントのバケット', () => {
    const org = buildOrg();
    org.management.hasResourceProperties('AWS::CloudTrail::Trail', {
      IsOrganizationTrail: true,
      IsMultiRegionTrail: true,
      EnableLogFileValidation: true,
      S3BucketName: 'koutei-org-trail-444444444444',
      TrailName: 'koutei-org-trail',
    });
    expect(org.stacks.logArchive.account).toBe('444444444444');
    expect(org.stacks.organization.account).toBe('333333333333');
  });

  it('ログアーカイブのバケット：コンプライアンスモードのオブジェクトロック（1年）・公開なし・TLS 必須・CloudTrail だけが書ける', () => {
    const org = buildOrg();
    org.logArchive.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: 'koutei-org-trail-444444444444',
      ObjectLockEnabled: true,
      ObjectLockConfiguration: {
        ObjectLockEnabled: 'Enabled',
        Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 365 } },
      },
      PublicAccessBlockConfiguration: Match.objectLike({
        BlockPublicAcls: true,
        RestrictPublicBuckets: true,
      }),
    });
    org.logArchive.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain' });
    const policy = JSON.stringify(org.logArchive.findResources('AWS::S3::BucketPolicy'));
    expect(policy).toContain('cloudtrail.amazonaws.com');
    expect(policy).toContain('aws:SourceArn');
    expect(policy).toContain('aws:SecureTransport');
  });
});
