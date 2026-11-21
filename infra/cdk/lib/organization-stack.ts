import * as cdk from 'aws-cdk-lib';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as organizations from 'aws-cdk-lib/aws-organizations';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sso from 'aws-cdk-lib/aws-sso';
import type { Construct } from 'constructs';
import type { EnvConfig, OrgConfig } from './config.js';
import {
  permissionSets,
  scpBlockDataExfiltration,
  scpProtectSecurityServices,
  scpRegionRestriction,
  type PolicyJson,
} from './policies.js';

export const ORG_TRAIL_NAME = 'koutei-org-trail';

export interface OrganizationStackProps extends cdk.StackProps {
  org: OrgConfig;
  /** 許可セットのリソースの ARN を作るための prod・stg の設定。 */
  prod: EnvConfig;
  stg: EnvConfig;
}

/**
 * 組織（管理アカウントにデプロイ。ADR-010 4.・SEC-034・035）：
 * IAM Identity Center の許可セット、SCP、組織の CloudTrail の証跡。
 * 許可セットの「割り当て」は作らない（承認者が作業の間だけ割り当て、終わったら外す。手順書で記録）。
 * **管理アカウントには SCP が効かない**ため、ワークロードは置かず、ここの変更は人の承認のもとで行う。
 */
export class OrganizationStack extends cdk.Stack {
  readonly permissionSets: sso.CfnPermissionSet[] = [];
  readonly scps: organizations.CfnPolicy[] = [];

  constructor(scope: Construct, id: string, props: OrganizationStackProps) {
    super(scope, id, props);
    const { org, prod, stg } = props;

    for (const def of permissionSets(prod, stg)) {
      this.permissionSets.push(
        new sso.CfnPermissionSet(this, `PermissionSet${def.name}`, {
          instanceArn: org.ssoInstanceArn,
          name: def.name,
          description: def.description,
          sessionDuration: def.sessionDuration,
          managedPolicies: def.managedPolicies,
          inlinePolicy: def.inlinePolicy,
        }),
      );
    }

    const addScp = (name: string, description: string, content: PolicyJson) => {
      this.scps.push(
        new organizations.CfnPolicy(this, `Scp${name}`, {
          name: `koutei-${name}`,
          description,
          type: 'SERVICE_CONTROL_POLICY',
          content,
          targetIds: org.scpTargetIds,
        }),
      );
    };
    addScp(
      'region-restriction',
      '東京・大阪以外のリージョンでの操作の禁止（NFR-025）',
      scpRegionRestriction(),
    );
    addScp(
      'protect-security-services',
      'CloudTrail・GuardDuty・Config の停止・削除、組織からの離脱、ルートユーザーの利用、S3 のパブリックアクセスのブロック解除、IAM ユーザー・アクセスキーの作成の禁止',
      scpProtectSecurityServices(),
    );
    addScp(
      'block-data-exfiltration',
      'スナップショット・復旧ポイントの共有と組織外へのコピーの禁止（SEC-035）',
      scpBlockDataExfiltration([org.prodAccount, org.stgAccount]),
    );

    // 組織の証跡（保存先はログアーカイブのアカウントのバケット。1年・オブジェクトロック。SEC-034）
    const trail = new cloudtrail.Trail(this, 'OrgTrail', {
      trailName: ORG_TRAIL_NAME,
      isOrganizationTrail: true,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
      bucket: s3.Bucket.fromBucketName(this, 'TrailBucket', org.trailBucketName),
    });
    // 保存先のバケットのポリシー（CloudTrail の書き込み許可）は、ログアーカイブのアカウントの LogArchiveStack が持つ。
    cdk.Annotations.of(trail).acknowledgeWarning(
      '@aws-cdk/aws-cloudtrail:missingOrgIdForOrganizationTrail',
      'the bucket policy is managed in the log archive account (LogArchiveStack)',
    );
  }
}

export interface LogArchiveStackProps extends cdk.StackProps {
  org: OrgConfig;
}

/** ログアーカイブのアカウント（SEC-034）：組織の証跡の保存先。コンプライアンスモードのオブジェクトロック（1年）。 */
export class LogArchiveStack extends cdk.Stack {
  readonly bucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: LogArchiveStackProps) {
    super(scope, id, props);
    const { org } = props;
    this.bucket = new s3.Bucket(this, 'TrailBucket', {
      bucketName: org.trailBucketName,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: true,
      objectLockEnabled: true,
      objectLockDefaultRetention: s3.ObjectLockRetention.compliance(cdk.Duration.days(365)),
      lifecycleRules: [
        {
          id: 'expire-after-retention',
          expiration: cdk.Duration.days(400),
          noncurrentVersionExpiration: cdk.Duration.days(1),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const trailArn = `arn:aws:cloudtrail:${org.region}:${org.managementAccount}:trail/${ORG_TRAIL_NAME}`;
    const cloudTrail = new iam.ServicePrincipal('cloudtrail.amazonaws.com');
    this.bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AWSCloudTrailAclCheck',
        principals: [cloudTrail],
        actions: ['s3:GetBucketAcl'],
        resources: [this.bucket.bucketArn],
        conditions: { StringEquals: { 'aws:SourceArn': trailArn } },
      }),
    );
    this.bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AWSCloudTrailWrite',
        principals: [cloudTrail],
        actions: ['s3:PutObject'],
        resources: [this.bucket.arnForObjects('AWSLogs/*')],
        conditions: {
          StringEquals: { 'aws:SourceArn': trailArn, 's3:x-amz-acl': 'bucket-owner-full-control' },
        },
      }),
    );
  }
}
