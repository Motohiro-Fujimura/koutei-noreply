import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import { names, type EnvConfig } from './config.js';
import { cfnExecutionPolicy, permissionsBoundaryPolicy } from './policies.js';

export interface BootstrapPrereqStackProps extends cdk.StackProps {
  cfg: EnvConfig;
}

/**
 * `cdk bootstrap` の前に、人が（各アカウントで）1回だけデプロイするスタック（資産を持たないため bootstrap が要らない）。
 * 1. 作成するロールに必ず付ける権限の境界（-permissions-boundary）
 * 2. CloudFormation の実行ロールの権限（-cfn-exec）。このシステムで使うサービスに限る
 * `cdk bootstrap --cloudformation-execution-policies <2 の ARN>` に渡す（手順は docs/09_release/環境構成.md）。
 * IAM Identity Center・Organizations・CloudTrail・SCP は、この権限では変更できない。
 */
export class BootstrapPrereqStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: BootstrapPrereqStackProps) {
    super(scope, id, { ...props, synthesizer: new cdk.BootstraplessSynthesizer() });
    const { cfg } = props;
    const n = names(cfg);

    const boundary = new iam.ManagedPolicy(this, 'Boundary', {
      managedPolicyName: `${cfg.prefix}-permissions-boundary`,
      description:
        'このシステムのロールの権限の境界（IAM の変更・組織・Identity Center を含めない）',
      document: iam.PolicyDocument.fromJson(permissionsBoundaryPolicy(cfg)),
    });
    const exec = new iam.ManagedPolicy(this, 'CfnExec', {
      managedPolicyName: `${cfg.prefix}-cfn-exec`,
      description:
        'CloudFormation の実行ロールの権限（このシステムで使うサービスに限る。権限の境界つきのロールだけ作れる）',
      document: iam.PolicyDocument.fromJson(cfnExecutionPolicy(cfg)),
    });
    boundary.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
    exec.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);

    new cdk.CfnOutput(this, 'BootstrapCommandPolicyArn', { value: n.cfnExecPolicyArn });
    new cdk.CfnOutput(this, 'BoundaryPolicyArn', { value: n.boundaryPolicyArn });
  }
}
