/**
 * 権限・許可セット・SCP の文書（ADR-010 4.・5.、SEC-029・031・035・036・037）。
 * 純粋な JSON を返す関数にして、CDK のスタック（許可セット・マネージドポリシー・SCP）と単体試験が同じものを使う。
 */
import {
  names,
  ssoRoleArnPattern,
  BACKUP_REGION,
  PRIMARY_REGION,
  type EnvConfig,
} from './config.js';

export interface PolicyStatementJson {
  Sid?: string;
  Effect: 'Allow' | 'Deny';
  Action?: string[];
  NotAction?: string[];
  Resource?: string | string[];
  NotResource?: string[];
  Principal?: unknown;
  Condition?: Record<string, Record<string, string | string[]>>;
}
export interface PolicyJson {
  Version: '2012-10-17';
  Statement: PolicyStatementJson[];
}

const doc = (statement: PolicyStatementJson[]): PolicyJson => ({
  Version: '2012-10-17',
  Statement: statement,
});

type Cfg = Pick<
  EnvConfig,
  | 'prefix'
  | 'account'
  | 'region'
  | 'backupRegion'
  | 'ssoRegion'
  | 'bootstrapQualifier'
  | 'envName'
  | 'dbResourceId'
>;

/** 監査系のロググループ（ProdAudit だけが読める。ADR-010 5.、SEC-031・036）。 */
export function auditLogGroupArns(cfg: Cfg): string[] {
  const n = names(cfg);
  const g = (name: string) => `arn:aws:logs:*:${cfg.account}:log-group:${name}`;
  return [
    g(`${n.auditLogGroup}`),
    g(`${n.auditLogGroup}:*`),
    g(`${n.execLogGroup}`),
    g(`${n.execLogGroup}:*`),
    g(`${n.rdsPostgresLogGroup}`),
    g(`${n.rdsPostgresLogGroup}:*`),
  ];
}

/** 監査系のロググループの読み出しの経路（SEC-036：GetLogEvents 以外も拒否する）。 */
export const LOG_READ_ACTIONS = [
  'logs:GetLogEvents',
  'logs:FilterLogEvents',
  'logs:GetLogRecord',
  'logs:GetQueryResults',
  'logs:StartQuery',
  'logs:StartLiveTail',
  'logs:CreateExportTask',
  'logs:PutSubscriptionFilter',
  'logs:PutDestination',
  'logs:Unmask',
];

/** SEC-037：検知の仕組み（EventBridge・Lambda・SNS）を変更できない。変更できるのは gha-infra の実行ロールだけ。 */
export const DETECTION_TAMPER_ACTIONS = [
  'events:PutRule',
  'events:DeleteRule',
  'events:DisableRule',
  'events:PutTargets',
  'events:RemoveTargets',
  'lambda:UpdateFunctionCode',
  'lambda:UpdateFunctionConfiguration',
  'lambda:DeleteFunction',
  'lambda:AddPermission',
  'lambda:RemovePermission',
  'lambda:PutFunctionConcurrency',
  'sns:DeleteTopic',
  'sns:SetTopicAttributes',
  'sns:Subscribe',
  'sns:Unsubscribe',
  'sns:SetSubscriptionAttributes',
  // ADR-010 追記案 F：migrate・smoke のステートマシンの定義・ロールの変更（SEC-106）
  'states:CreateStateMachine',
  'states:UpdateStateMachine',
  'states:DeleteStateMachine',
];

/**
 * RDS のログ・Performance Insights を API で直接読む経路（SEC-117）。pgaudit のログは CloudWatch Logs の監査系ロググループ
 * （ProdAudit だけが読める）に出ているが、RDS の API でログファイルを取り出せば、その拒否を通らない。
 */
export const RDS_LOG_DIRECT_READ_ACTIONS = [
  'rds:DownloadDBLogFilePortion',
  'rds:DownloadCompleteDBLogFile',
  'pi:*',
];

/** データの持ち出しにつながる操作（SEC-035）。 */
export const EXFIL_ACTIONS = [
  'rds:ModifyDBSnapshotAttribute',
  'rds:ModifyDBClusterSnapshotAttribute',
  'rds:CopyDBSnapshot',
  'rds:StartExportTask',
  'ec2:ModifySnapshotAttribute',
  'backup:StartCopyJob',
  'backup:PutBackupVaultAccessPolicy',
  'backup:DeleteBackupVaultAccessPolicy',
];

export const RESTORE_ACTIONS = [
  'backup:StartRestoreJob',
  'rds:RestoreDBInstanceFromDBSnapshot',
  'rds:RestoreDBInstanceToPointInTime',
  'rds:RestoreDBInstanceFromS3',
];

export const VIEW_MANAGED_POLICY = 'arn:aws:iam::aws:policy/job-function/ViewOnlyAccess';

/** ProdView・ProdOps が共通で持つ読み取り（ReadOnlyAccess は使わない。SEC-031）と、明示的な拒否。 */
function viewStatements(cfg: Cfg): PolicyStatementJson[] {
  const n = names(cfg);
  return [
    {
      Sid: 'ViewMetricsAlarmsAndStatus',
      Effect: 'Allow',
      Action: [
        'cloudwatch:Describe*',
        'cloudwatch:Get*',
        'cloudwatch:List*',
        'ecs:Describe*',
        'ecs:List*',
        'rds:Describe*',
        'rds:ListTagsForResource',
        'elasticloadbalancing:Describe*',
      ],
      Resource: '*',
    },
    {
      Sid: 'ReadAppLogGroup',
      Effect: 'Allow',
      Action: [
        'logs:GetLogEvents',
        'logs:FilterLogEvents',
        'logs:StartQuery',
        'logs:GetQueryResults',
      ],
      Resource: [
        `arn:aws:logs:${cfg.region}:${cfg.account}:log-group:${n.appLogGroup}`,
        `arn:aws:logs:${cfg.region}:${cfg.account}:log-group:${n.appLogGroup}:*`,
        `arn:aws:logs:${cfg.region}:${cfg.account}:log-group:${n.jobsLogGroup}`,
        `arn:aws:logs:${cfg.region}:${cfg.account}:log-group:${n.jobsLogGroup}:*`,
      ],
    },
    {
      Sid: 'DenySecretAndDataReads',
      Effect: 'Deny',
      Action: [
        's3:GetObject',
        's3:GetObjectVersion',
        'kms:Decrypt',
        'secretsmanager:GetSecretValue',
        'ssm:GetParameter*',
        ...RESTORE_ACTIONS,
        ...EXFIL_ACTIONS,
        ...DETECTION_TAMPER_ACTIONS,
        ...RDS_LOG_DIRECT_READ_ACTIONS,
      ],
      Resource: '*',
    },
    {
      Sid: 'DenyAuditLogReads',
      Effect: 'Deny',
      Action: LOG_READ_ACTIONS,
      Resource: auditLogGroupArns(cfg),
    },
  ];
}

export function prodViewPolicy(cfg: Cfg): PolicyJson {
  return doc(viewStatements(cfg));
}

/**
 * ProdOps（SEC-029・035）：ops のタスクの起動・ECS Exec・DB への IAM 接続だけ。復元・秘密・鍵の復号は持たない。
 * 作業の間だけ承認者が割り当てる（セッション 1 時間）。
 */
export function prodOpsPolicy(cfg: Cfg): PolicyJson {
  const n = names(cfg);
  const acct = cfg.account;
  const r = cfg.region;
  const cluster = `arn:aws:ecs:${r}:${acct}:cluster/${n.clusterName}`;
  const opsTaskDef = `arn:aws:ecs:${r}:${acct}:task-definition/${n.families.ops}:*`;
  return doc([
    {
      Sid: 'RunOpsTaskOnly',
      Effect: 'Allow',
      Action: ['ecs:RunTask'],
      Resource: opsTaskDef,
      Condition: { ArnEquals: { 'ecs:cluster': cluster } },
    },
    {
      Sid: 'ExecOpsTaskOnly',
      Effect: 'Allow',
      Action: ['ecs:ExecuteCommand'],
      Resource: `arn:aws:ecs:${r}:${acct}:task/${n.clusterName}/*`,
      Condition: {
        ArnEquals: { 'ecs:cluster': cluster },
        ArnLike: { 'ecs:task-definition': opsTaskDef },
      },
    },
    {
      Sid: 'StopOpsTaskOnly',
      Effect: 'Allow',
      Action: ['ecs:StopTask'],
      Resource: `arn:aws:ecs:${r}:${acct}:task/${n.clusterName}/*`,
      Condition: {
        ArnEquals: { 'ecs:cluster': cluster },
        ArnLike: { 'ecs:task-definition': opsTaskDef },
      },
    },
    {
      Sid: 'PassOpsRolesOnly',
      Effect: 'Allow',
      Action: ['iam:PassRole'],
      Resource: [n.roleArn('ops-exec'), n.roleArn('ops-task')],
      Condition: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
    },
    {
      // 個人の IAM 認証トークン（15分）で接続できる DB ユーザーは app_ops・app_bootstrap だけ（SEC-024）。
      // 資源は本番 DB の DbiResourceId（DataStack の出力 DbResourceId を、組織のスタックのデプロイ時に
      // コンテキスト prodDbResourceId で渡す。SEC-119）。未指定（最初のデプロイ）は * で、データ層のデプロイ後に必ず渡す。
      Sid: 'ConnectAsOpsDbUsersOnly',
      Effect: 'Allow',
      Action: ['rds-db:connect'],
      Resource: [
        `arn:aws:rds-db:${r}:${acct}:dbuser:${cfg.dbResourceId ?? '*'}/app_ops`,
        `arn:aws:rds-db:${r}:${acct}:dbuser:${cfg.dbResourceId ?? '*'}/app_bootstrap`,
      ],
    },
    // テスト用リスナー（8443）の許可元の変更（セキュリティグループの変更）の権限は持たない（SEC-112）。
    // 作業者の IP の追加・取り消しは CDK のコンテキスト（testListenerExtraCidrs。/32 だけ）で、production-infra の承認を経て行う。
    ...viewStatements(cfg),
    {
      Sid: 'DenyChangesAndRestore',
      Effect: 'Deny',
      Action: [
        'ecs:RegisterTaskDefinition',
        'ecs:DeregisterTaskDefinition',
        'ecs:UpdateService',
        'ecs:CreateService',
        'ecs:DeleteService',
        'kms:Encrypt',
        'kms:GenerateDataKey*',
        'rds:Modify*',
        'rds:Delete*',
        'rds:Create*',
        'iam:Create*',
        'iam:Put*',
        'iam:Attach*',
        'iam:Update*',
        'iam:Delete*',
        'ec2:AuthorizeSecurityGroup*',
        'ec2:RevokeSecurityGroup*',
        'ec2:ModifySecurityGroupRules',
        'ec2:UpdateSecurityGroupRuleDescriptions*',
      ],
      Resource: '*',
    },
    {
      // 復元用のロール（prod-restore）は引き受けられない（SEC-035：復元は ProdRestore・BreakGlass だけ）
      Sid: 'DenyAssumeRestoreRole',
      Effect: 'Deny',
      Action: ['sts:AssumeRole'],
      Resource: n.restoreRoleArn,
    },
  ]);
}

/** ProdRestore（SEC-035）：復元の作業のときだけ、2名の承認で割り当てる。復元用のロールを引き受けるだけ。 */
export function prodRestorePolicy(cfg: Cfg): PolicyJson {
  const n = names(cfg);
  return doc([
    {
      Sid: 'AssumeRestoreRoleOnly',
      Effect: 'Allow',
      Action: ['sts:AssumeRole'],
      Resource: n.restoreRoleArn,
    },
    ...viewStatements(cfg).filter((s) => s.Sid === 'ViewMetricsAlarmsAndStatus'),
    {
      Sid: 'DenyDirectLogReads',
      Effect: 'Deny',
      Action: RDS_LOG_DIRECT_READ_ACTIONS,
      Resource: '*',
    },
  ]);
}

/** ProdAudit（SEC-028・031・036）：監査役が必要なときだけ。読み取りだけ。作業者本人には割り当てない。 */
export function prodAuditPolicy(cfg: Cfg): PolicyJson {
  const n = names(cfg);
  return doc([
    {
      Sid: 'ReadAuditLogGroups',
      Effect: 'Allow',
      Action: [
        'logs:GetLogEvents',
        'logs:FilterLogEvents',
        'logs:GetLogRecord',
        'logs:GetQueryResults',
        'logs:StartQuery',
        'logs:DescribeLogStreams',
        'logs:DescribeLogGroups',
      ],
      Resource: auditLogGroupArns(cfg),
    },
    {
      Sid: 'DecryptAuditKey',
      Effect: 'Allow',
      Action: ['kms:Decrypt', 'kms:DescribeKey'],
      Resource: `arn:aws:kms:${cfg.region}:${cfg.account}:key/*`,
      Condition: {
        'ForAnyValue:StringEquals': { 'kms:ResourceAliases': `alias/${cfg.prefix}-audit-logs` },
      },
    },
    {
      Sid: 'ReadAlbAccessLogs',
      Effect: 'Allow',
      Action: ['s3:GetObject', 's3:ListBucket'],
      Resource: [`arn:aws:s3:::${n.albLogBucket}`, `arn:aws:s3:::${n.albLogBucket}/*`],
    },
    {
      Sid: 'ReadTrail',
      Effect: 'Allow',
      Action: ['cloudtrail:LookupEvents', 'cloudtrail:GetTrailStatus', 'cloudtrail:DescribeTrails'],
      Resource: '*',
    },
    {
      Sid: 'DenyWrites',
      Effect: 'Deny',
      Action: [
        'ecs:*',
        'rds:*',
        'ec2:*',
        'iam:*',
        'secretsmanager:*',
        'backup:*',
        's3:Put*',
        's3:Delete*',
        ...RESTORE_ACTIONS,
        ...DETECTION_TAMPER_ACTIONS,
      ],
      Resource: '*',
    },
  ]);
}

/** StgDeveloper（stg のアカウントだけに割り当てる）：stg の変更。本番には権限なし（アカウント分離）。 */
export function stgDeveloperPolicy(): PolicyJson {
  return doc([
    {
      Sid: 'DenyIdentityAndOrg',
      Effect: 'Deny',
      Action: [
        'iam:CreateUser',
        'iam:CreateAccessKey',
        'iam:CreateLoginProfile',
        'organizations:*',
        'sso:*',
        'sso-directory:*',
        'cloudtrail:StopLogging',
        'cloudtrail:DeleteTrail',
        'cloudtrail:UpdateTrail',
        'guardduty:DeleteDetector',
      ],
      Resource: '*',
    },
  ]);
}

// ---------------------------------------------------------------------------
// CloudFormation の実行ロールの権限と、作成するロールの権限の境界（ADR-010 3. の 4.）
// ---------------------------------------------------------------------------

/** このシステムで使うサービス（実行ロール・権限の境界で共通）。 */
const SERVICE_ACTIONS = [
  'ec2:*',
  'ecs:*',
  'ecr:*',
  'elasticloadbalancing:*',
  'rds:*',
  'kms:*',
  'secretsmanager:*',
  'logs:*',
  'cloudwatch:*',
  'sns:*',
  'events:*',
  'scheduler:*',
  'states:*', // migrate・smoke の起動を任せる Step Functions（SEC-106）
  'sqs:*', // Scheduler・Lambda の DLQ（RV6-003・RV6-014）
  'backup:*',
  'backup-storage:*',
  's3:*',
  'synthetics:*',
  'lambda:*',
  'wafv2:*',
  'route53:*',
  'route53resolver:*',
  'guardduty:*',
  'application-autoscaling:*',
  'acm:DescribeCertificate',
  'acm:ListCertificates',
  'ssm:GetParameter*',
  'ssm:PutParameter',
  'ssm:DeleteParameter',
  'ssmmessages:*',
  'rds-db:connect',
];

const FORBIDDEN_ACTIONS = [
  'iam:CreateUser',
  'iam:CreateAccessKey',
  'iam:CreateLoginProfile',
  'iam:UpdateLoginProfile',
  'sso:*',
  'sso-directory:*',
  'identitystore:*',
  'organizations:*',
  'account:*',
  'cloudtrail:StopLogging',
  'cloudtrail:DeleteTrail',
  'cloudtrail:UpdateTrail',
  'cloudtrail:PutEventSelectors',
  'config:StopConfigurationRecorder',
  'config:DeleteConfigurationRecorder',
  'config:DeleteDeliveryChannel',
];

/** 作成するロールに必ず付ける権限の境界。IAM の変更・組織・Identity Center は含めない。 */
export function permissionsBoundaryPolicy(cfg: Cfg): PolicyJson {
  return doc([
    { Sid: 'ServicesOfThisSystem', Effect: 'Allow', Action: SERVICE_ACTIONS, Resource: '*' },
    {
      Sid: 'PassRoleAndAssumeBootstrapRoles',
      Effect: 'Allow',
      Action: [
        'iam:PassRole',
        'iam:GetRole',
        'cloudformation:DescribeStacks',
        'cloudformation:DescribeStackResources',
      ],
      Resource: '*',
    },
    {
      Sid: 'AssumeCdkBootstrapRolesOnly',
      Effect: 'Allow',
      Action: ['sts:AssumeRole'],
      Resource: `arn:aws:iam::${cfg.account}:role/cdk-${cfg.bootstrapQualifier}-*`,
    },
    { Sid: 'DenyForbidden', Effect: 'Deny', Action: FORBIDDEN_ACTIONS, Resource: '*' },
    {
      Sid: 'DenyBoundaryTampering',
      Effect: 'Deny',
      Action: ['iam:DeleteRolePermissionsBoundary', 'iam:PutRolePermissionsBoundary'],
      Resource: '*',
    },
  ]);
}

/**
 * CloudFormation の実行ロールのマネージドポリシー：このシステムで使うサービスに限る。
 * IAM は、権限の境界を付けるロールの作成・変更だけ。IAM Identity Center・Organizations・CloudTrail・SCP は変更できない。
 */
export function cfnExecutionPolicy(cfg: Cfg): PolicyJson {
  const n = names(cfg);
  const acct = cfg.account;
  // 実行ロールが作る・変えるロールは、このシステムの名前（koutei-<env>-…、gha-…）に限る。境界のない既存のロール
  // （OrganizationAccountAccessRole など）の信頼ポリシー・権限は変更できない（SEC-109）。
  const ownRoles = [
    `arn:aws:iam::${acct}:role/${cfg.prefix}-*`,
    `arn:aws:iam::${acct}:role/gha-release-${cfg.envName}`,
    `arn:aws:iam::${acct}:role/gha-infra-${cfg.envName}`,
  ];
  const protectedRoles = [
    `arn:aws:iam::${acct}:role/cdk-${cfg.bootstrapQualifier}-*`,
    `arn:aws:iam::${acct}:role/aws-reserved/*`,
    `arn:aws:iam::${acct}:role/aws-service-role/*`,
    `arn:aws:iam::${acct}:role/OrganizationAccountAccessRole`,
  ];
  return doc([
    { Sid: 'ServicesOfThisSystem', Effect: 'Allow', Action: SERVICE_ACTIONS, Resource: '*' },
    {
      Sid: 'CreateRolesOnlyWithBoundary',
      Effect: 'Allow',
      Action: ['iam:CreateRole', 'iam:PutRolePermissionsBoundary'],
      Resource: ownRoles,
      Condition: { StringEquals: { 'iam:PermissionsBoundary': n.boundaryPolicyArn } },
    },
    {
      // 信頼ポリシー・権限の変更は、境界が付いているロールだけ
      Sid: 'ChangeBoundedRolesOnly',
      Effect: 'Allow',
      Action: [
        'iam:AttachRolePolicy',
        'iam:DetachRolePolicy',
        'iam:PutRolePolicy',
        'iam:DeleteRolePolicy',
      ],
      Resource: ownRoles,
      Condition: { StringEquals: { 'iam:PermissionsBoundary': n.boundaryPolicyArn } },
    },
    {
      Sid: 'ManageOwnRoles',
      Effect: 'Allow',
      Action: [
        'iam:DeleteRole',
        'iam:UpdateRole',
        'iam:UpdateRoleDescription',
        'iam:UpdateAssumeRolePolicy', // iam:PermissionsBoundary の条件に対応しない操作。名前で限る
        'iam:TagRole',
        'iam:UntagRole',
        'iam:PassRole',
      ],
      Resource: ownRoles,
    },
    {
      Sid: 'ReadIam',
      Effect: 'Allow',
      Action: ['iam:Get*', 'iam:List*'],
      Resource: '*',
    },
    {
      Sid: 'ServiceLinkedRoles',
      Effect: 'Allow',
      Action: ['iam:CreateServiceLinkedRole'],
      Resource: `arn:aws:iam::${acct}:role/aws-service-role/*`,
    },
    {
      Sid: 'GitHubOidcProvider',
      Effect: 'Allow',
      Action: [
        'iam:CreateOpenIDConnectProvider',
        'iam:DeleteOpenIDConnectProvider',
        'iam:UpdateOpenIDConnectProviderThumbprint',
        'iam:AddClientIDToOpenIDConnectProvider',
        'iam:RemoveClientIDFromOpenIDConnectProvider',
        'iam:TagOpenIDConnectProvider',
      ],
      Resource: `arn:aws:iam::${acct}:oidc-provider/token.actions.githubusercontent.com`,
    },
    {
      Sid: 'ManagedPoliciesOfThisSystem',
      Effect: 'Allow',
      Action: [
        'iam:CreatePolicy',
        'iam:CreatePolicyVersion',
        'iam:DeletePolicy',
        'iam:DeletePolicyVersion',
        'iam:SetDefaultPolicyVersion',
      ],
      Resource: `arn:aws:iam::${acct}:policy/${cfg.prefix}-*`,
    },
    {
      Sid: 'DenyTouchingBootstrapAndGuardrails',
      Effect: 'Deny',
      Action: [
        'iam:DeleteRole',
        'iam:UpdateAssumeRolePolicy',
        'iam:AttachRolePolicy',
        'iam:DetachRolePolicy',
        'iam:PutRolePolicy',
        'iam:DeleteRolePolicy',
        'iam:DeleteRolePermissionsBoundary',
        'iam:PutRolePermissionsBoundary',
      ],
      Resource: protectedRoles,
    },
    {
      Sid: 'DenyChangingTheGuardrailPolicies',
      Effect: 'Deny',
      Action: [
        'iam:CreatePolicyVersion',
        'iam:DeletePolicy',
        'iam:DeletePolicyVersion',
        'iam:SetDefaultPolicyVersion',
      ],
      Resource: [n.boundaryPolicyArn, n.cfnExecPolicyArn],
    },
    { Sid: 'DenyForbidden', Effect: 'Deny', Action: FORBIDDEN_ACTIONS, Resource: '*' },
  ]);
}

// ---------------------------------------------------------------------------
// SCP（組織全体の禁止事項。管理アカウントには効かない。ADR-010 4.、SEC-034・035）
// ---------------------------------------------------------------------------

/** グローバルサービス（リージョンの制限から除く最小限）。 */
const GLOBAL_SERVICE_ACTIONS = [
  'iam:*',
  'organizations:*',
  'sts:*',
  'sso:*',
  'sso-directory:*',
  'identitystore:*',
  'route53:*',
  'route53domains:*',
  'cloudfront:*',
  'support:*',
  'budgets:*',
  'ce:*',
  'cur:*',
  'health:*',
  'trustedadvisor:*',
  'account:*',
  'waf:*',
  'wafv2:*',
  'globalaccelerator:*',
  'shield:*',
  'sts:GetCallerIdentity',
  's3:GetBucketLocation',
  's3:ListAllMyBuckets',
];

export function scpRegionRestriction(): PolicyJson {
  return doc([
    {
      Sid: 'DenyOutsideTokyoOsaka',
      Effect: 'Deny',
      NotAction: GLOBAL_SERVICE_ACTIONS,
      Resource: '*',
      Condition: {
        StringNotEquals: { 'aws:RequestedRegion': [PRIMARY_REGION, BACKUP_REGION] },
      },
    },
  ]);
}

export function scpProtectSecurityServices(): PolicyJson {
  return doc([
    {
      Sid: 'DenyStoppingAuditServices',
      Effect: 'Deny',
      Action: [
        'cloudtrail:StopLogging',
        'cloudtrail:DeleteTrail',
        'cloudtrail:UpdateTrail',
        'cloudtrail:PutEventSelectors',
        'guardduty:DisassociateFromMasterAccount',
        'guardduty:DisassociateFromAdministratorAccount',
        'guardduty:StopMonitoringMembers',
        'config:StopConfigurationRecorder',
        'config:DeleteConfigurationRecorder',
        'config:DeleteDeliveryChannel',
        'config:DeleteConfigRule',
      ],
      Resource: '*',
    },
    {
      // MonitoringStack が detector を管理する（更新・stg のスタック削除）ため、CloudFormation の実行ロールだけは例外（RV6-008）
      Sid: 'DenyChangingGuardDutyDetectorExceptCfnExec',
      Effect: 'Deny',
      Action: ['guardduty:DeleteDetector', 'guardduty:UpdateDetector'],
      Resource: '*',
      Condition: {
        StringNotLike: { 'aws:PrincipalArn': `arn:aws:iam::*:role/cdk-*-cfn-exec-role-*` },
      },
    },
    {
      // 境界のない既存の管理用ロールの信頼ポリシー・権限は、誰も変更できない（SEC-109）。管理アカウントには SCP は効かない
      Sid: 'DenyChangingOrganizationAccessRole',
      Effect: 'Deny',
      Action: [
        'iam:UpdateAssumeRolePolicy',
        'iam:AttachRolePolicy',
        'iam:DetachRolePolicy',
        'iam:PutRolePolicy',
        'iam:DeleteRolePolicy',
        'iam:DeleteRole',
        'iam:PutRolePermissionsBoundary',
        'iam:DeleteRolePermissionsBoundary',
      ],
      Resource: 'arn:aws:iam::*:role/OrganizationAccountAccessRole',
    },
    {
      Sid: 'DenyLeavingOrganization',
      Effect: 'Deny',
      Action: ['organizations:LeaveOrganization'],
      Resource: '*',
    },
    {
      Sid: 'DenyRootUser',
      Effect: 'Deny',
      Action: ['*'],
      Resource: '*',
      Condition: { StringLike: { 'aws:PrincipalArn': 'arn:aws:iam::*:root' } },
    },
    {
      Sid: 'DenyDisablingS3PublicAccessBlock',
      Effect: 'Deny',
      Action: ['s3:PutAccountPublicAccessBlock', 's3:PutBucketPublicAccessBlock'],
      Resource: '*',
      Condition: {
        StringNotLike: { 'aws:PrincipalArn': `arn:aws:iam::*:role/cdk-*-cfn-exec-role-*` },
      },
    },
    {
      // 人の入口は IAM Identity Center だけ（IAM ユーザーとアクセスキーを作らない）
      Sid: 'DenyIamUsersAndAccessKeys',
      Effect: 'Deny',
      Action: [
        'iam:CreateUser',
        'iam:CreateAccessKey',
        'iam:CreateLoginProfile',
        'iam:UpdateLoginProfile',
      ],
      Resource: '*',
    },
  ]);
}

/** SEC-035 ③：スナップショット・復旧ポイントの組織外への共有・コピーの禁止。復元は VPC 内の一時タスクで行う。 */
export function scpBlockDataExfiltration(accounts: string[]): PolicyJson {
  return doc([
    {
      Sid: 'DenySnapshotSharing',
      Effect: 'Deny',
      Action: [
        'rds:ModifyDBSnapshotAttribute',
        'rds:ModifyDBClusterSnapshotAttribute',
        'ec2:ModifySnapshotAttribute',
        'ec2:ModifyImageAttribute',
        'rds:StartExportTask',
      ],
      Resource: '*',
    },
    {
      // AWS Backup のコピーは、このシステムのボールトへのものだけ（それ以外のコピー先を拒否）。
      // StartCopyJob の資源はコピー元の復旧ポイントなので、NotResource ではなく条件キー backup:CopyTargets で
      // コピー先を判定する（SEC-118）。コピー先のどれか1つでも許可外なら拒否
      Sid: 'DenyBackupCopyOutsideOsakaVaults',
      Effect: 'Deny',
      Action: ['backup:StartCopyJob'],
      Resource: '*',
      Condition: {
        'ForAnyValue:ArnNotLike': {
          'backup:CopyTargets': accounts.flatMap((a) => [
            `arn:aws:backup:${BACKUP_REGION}:${a}:backup-vault:koutei-*`,
            `arn:aws:backup:${PRIMARY_REGION}:${a}:backup-vault:koutei-*`,
          ]),
        },
      },
    },
    {
      Sid: 'DenyBackupVaultPolicyTampering',
      Effect: 'Deny',
      Action: [
        'backup:PutBackupVaultAccessPolicy',
        'backup:DeleteBackupVaultAccessPolicy',
        'backup:DeleteBackupVault',
      ],
      Resource: '*',
      Condition: {
        StringNotLike: { 'aws:PrincipalArn': `arn:aws:iam::*:role/cdk-*-cfn-exec-role-*` },
      },
    },
  ]);
}

/** 許可セットの定義（組織のスタックが使う）。 */
export interface PermissionSetDef {
  name: string;
  description: string;
  sessionDuration: string;
  managedPolicies: string[];
  inlinePolicy: PolicyJson;
  /** どのアカウントに割り当てる許可セットか（割り当ては承認者が作業の間だけ。CDK では行わない）。 */
  targetAccount: 'prod' | 'stg' | 'prod-or-stg';
}

export function permissionSets(prod: Cfg, _stg: Cfg): PermissionSetDef[] {
  return [
    {
      name: 'ProdView',
      description: '本番の常時の閲覧（ReadOnlyAccess は使わない。SEC-031）',
      sessionDuration: 'PT8H',
      managedPolicies: [VIEW_MANAGED_POLICY],
      inlinePolicy: prodViewPolicy(prod),
      targetAccount: 'prod',
    },
    {
      name: 'ProdOps',
      description:
        '本番の運用作業（ops の一時タスクと ECS Exec だけ。作業の間だけ割り当てる。SEC-029・035）',
      sessionDuration: 'PT1H',
      managedPolicies: [VIEW_MANAGED_POLICY],
      inlinePolicy: prodOpsPolicy(prod),
      targetAccount: 'prod',
    },
    {
      name: 'ProdRestore',
      description: '本番の復元（2名の承認で割り当て、引き受けは即時に通知。SEC-035）',
      sessionDuration: 'PT1H',
      managedPolicies: [VIEW_MANAGED_POLICY],
      inlinePolicy: prodRestorePolicy(prod),
      targetAccount: 'prod',
    },
    {
      name: 'ProdAudit',
      description: '監査ログの読み取り（監査役。作業者本人には割り当てない。SEC-028・036）',
      sessionDuration: 'PT4H',
      managedPolicies: [],
      inlinePolicy: prodAuditPolicy(prod),
      targetAccount: 'prod',
    },
    {
      name: 'StgDeveloper',
      description: 'stg の変更（stg のアカウントだけに割り当てる。本番には権限なし）',
      sessionDuration: 'PT8H',
      managedPolicies: ['arn:aws:iam::aws:policy/PowerUserAccess'],
      inlinePolicy: stgDeveloperPolicy(),
      targetAccount: 'stg',
    },
    {
      name: 'BreakGlass',
      description:
        '障害時の緊急用（2名の承認で割り当て、作業の後すぐ外す。使用は即時に通知。SCP の禁止は残る）',
      sessionDuration: 'PT1H',
      managedPolicies: ['arn:aws:iam::aws:policy/AdministratorAccess'],
      inlinePolicy: doc([
        {
          Sid: 'DenyIdentityAndOrg',
          Effect: 'Deny',
          Action: ['sso:*', 'organizations:*'],
          Resource: '*',
        },
      ]),
      targetAccount: 'prod-or-stg',
    },
  ];
}

export { ssoRoleArnPattern };
