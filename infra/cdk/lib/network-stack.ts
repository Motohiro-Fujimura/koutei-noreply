import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as r53r from 'aws-cdk-lib/aws-route53resolver';
import type { Construct } from 'constructs';
import type { EnvConfig } from './config.js';

/** アプリのコンテナが待ち受けるポート（apps/api の PORT 既定値）。 */
export const APP_PORT = 3000;
export const TEST_LISTENER_PORT = 8443;

/** 一時タスク・アプリのセキュリティグループ名（DB へ入れる側）。 */
export const DB_CLIENTS = ['app', 'migrate', 'ops', 'backup', 'purge', 'restore'] as const;
export type DbClient = (typeof DB_CLIENTS)[number];

export interface NetworkStackProps extends cdk.StackProps {
  cfg: EnvConfig;
}

/**
 * ネットワーク（ADR-001・004・010、基本設計 3.1）。
 * VPC（2AZ）、パブリック（ALB・NAT）／プライベート（ECS）／DB 用（隔離）サブネット、NAT（固定 IP）、
 * セキュリティグループ（最小）、S3 ゲートウェイエンドポイント、フローログ（1年）。
 * SEC-033 のインターフェース型エンドポイントと DNS Firewall は、判断待ちのためフラグ（既定オフ）。
 */
export class NetworkStack extends cdk.Stack {
  /**
   * AZ は固定する（基本設計：AZ-a・AZ-c）。CDK は VPC の作成時に Stack.availabilityZones（＝AWS への問い合わせ）
   * を参照するため、上書きして synth で AWS に接続しないようにする。
   */
  override get availabilityZones(): string[] {
    return [`${this.region}a`, `${this.region}c`];
  }

  readonly vpc: ec2.Vpc;
  readonly natEips: ec2.CfnEIP[] = [];
  readonly natGatewayIds: string[] = [];
  readonly albSg: ec2.SecurityGroup;
  readonly dbSg: ec2.SecurityGroup;
  readonly taskSgs: Record<DbClient | 'smoke', ec2.SecurityGroup>;

  constructor(scope: Construct, id: string, props: NetworkStackProps) {
    super(scope, id, props);
    const { cfg } = props;
    cdk.Annotations.of(this).acknowledgeWarning(
      'CloudFormation-Validate::W3010',
      'AZ is fixed on purpose (basic design: AZ-a and AZ-c) so that synth never calls AWS',
    );

    // NAT の固定 IP（テスト用リスナーの許可元・復元用の取得元に使うため、自分で確保する）
    for (let i = 0; i < cfg.natGateways; i++) {
      this.natEips.push(new ec2.CfnEIP(this, `NatEip${i + 1}`, { domain: 'vpc' }));
    }

    // AZ は固定する（context の参照＝AWS への問い合わせを synth で行わないため）。基本設計：AZ-a・AZ-c。
    this.vpc = new ec2.Vpc(this, 'Vpc', {
      ipAddresses: ec2.IpAddresses.cidr(cfg.vpcCidr),
      availabilityZones: [`${cfg.region}a`, `${cfg.region}c`],
      natGateways: cfg.natGateways,
      natGatewayProvider: ec2.NatProvider.gateway({
        eipAllocationIds: this.natEips.map((e) => e.attrAllocationId),
      }),
      restrictDefaultSecurityGroup: true,
      subnetConfiguration: [
        {
          name: 'public',
          subnetType: ec2.SubnetType.PUBLIC,
          cidrMask: 24,
          mapPublicIpOnLaunch: false,
        },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'db', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      flowLogs: {
        all: {
          destination: ec2.FlowLogDestination.toCloudWatchLogs(
            new logs.LogGroup(this, 'FlowLogs', {
              retention: logs.RetentionDays.ONE_YEAR,
              removalPolicy: cfg.isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
            }),
          ),
          trafficType: ec2.FlowLogTrafficType.REJECT,
        },
      },
    });
    for (const child of this.vpc.node.findAll()) {
      if (child instanceof ec2.CfnNatGateway) this.natGatewayIds.push(child.ref);
    }

    // S3 ゲートウェイエンドポイント（ECR のレイヤー取得・S3 への通信を NAT に通さない）
    const s3Endpoint = this.vpc.addGatewayEndpoint('S3', {
      service: ec2.GatewayVpcEndpointAwsService.S3,
    });
    // エンドポイントのポリシー（SEC-033 の補足）：このアカウントの S3 の資源だけ。ECR のイメージの層は AWS 管理の
    // バケット（starport）にあるため、その GetObject だけを足す。自アカウント以外のバケットへの持ち出し・取得は通さない。
    // （stg で、ECR からのイメージの取得が通ることを確かめる）
    s3Endpoint.addToPolicy(
      new iam.PolicyStatement({
        sid: 'OwnAccountBucketsOnly',
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:*'],
        resources: ['*'],
        conditions: { StringEquals: { 'aws:ResourceAccount': cfg.account } },
      }),
    );
    s3Endpoint.addToPolicy(
      new iam.PolicyStatement({
        sid: 'EcrImageLayers',
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:GetObject'],
        resources: [`arn:aws:s3:::prod-${cfg.region}-starport-layer-bucket/*`],
      }),
    );

    // ---- セキュリティグループ ----
    this.albSg = new ec2.SecurityGroup(this, 'AlbSg', {
      vpc: this.vpc,
      // SG の説明は ASCII のみ（CloudFormation の制約）
      description:
        'ALB: 443 and 80 from the internet. 8443 (test listener) from NAT fixed IPs only',
      allowAllOutbound: false,
    });
    // ProdOps がテスト用リスナーの一時的な許可を追加・削除できるのは、このタグの付いた1つのセキュリティグループだけ
    cdk.Tags.of(this.albSg).add('koutei:sg-role', 'alb');
    this.albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS');
    this.albSg.addIngressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(80),
      'HTTP（HTTPS への 301 転送だけ）',
    );
    for (const [i, eip] of this.natEips.entries()) {
      this.albSg.addIngressRule(
        ec2.Peer.ipv4(`${eip.attrPublicIp}/32`),
        ec2.Port.tcp(TEST_LISTENER_PORT),
        `テスト用リスナー：NAT ${i + 1} の固定 IP（スモークテストの一時タスク）`,
      );
    }
    for (const cidr of cfg.testListenerExtraCidrs) {
      this.albSg.addIngressRule(
        ec2.Peer.ipv4(cidr),
        ec2.Port.tcp(TEST_LISTENER_PORT),
        'テスト用リスナー：作業者の一時的な許可（リリース作業の間だけ）',
      );
    }

    const mkTaskSg = (name: string, description: string) =>
      new ec2.SecurityGroup(this, `${name}Sg`, {
        vpc: this.vpc,
        description,
        allowAllOutbound: false,
      });

    this.dbSg = new ec2.SecurityGroup(this, 'DbSg', {
      vpc: this.vpc,
      description:
        'RDS: 5432 from app, migrate, ops, backup, purge and restore task security groups only',
      allowAllOutbound: false,
    });

    const sgs = {} as Record<DbClient | 'smoke', ec2.SecurityGroup>;
    const descriptions: Record<DbClient | 'smoke', string> = {
      app: 'app task: accepts the app port from the ALB only',
      migrate: 'migrate one-off task',
      ops: 'ops one-off task (ECS Exec)',
      backup: 'backup one-off task (pg_dump)',
      purge: 'purge one-off task',
      restore: 'restore one-off task (ECS Exec, restore role as the task role)',
      smoke: 'smoke one-off task (HTTPS to the test listener)',
    };
    for (const key of [...DB_CLIENTS, 'smoke'] as const) {
      const sg = mkTaskSg(key, descriptions[key]);
      // 外向きは 443 だけ（SEC-033）。AWS の API・ECR・漏えい照会（api.pwnedpasswords.com、app のみ）に使う。
      sg.addEgressRule(
        ec2.Peer.anyIpv4(),
        ec2.Port.tcp(443),
        'HTTPS（AWS API・ECR・Secrets Manager・ログ）',
      );
      sgs[key] = sg;
    }
    this.taskSgs = sgs;

    for (const key of DB_CLIENTS) {
      const sg = sgs[key];
      sg.addEgressRule(this.dbSg, ec2.Port.tcp(5432), 'RDS');
      this.dbSg.addIngressRule(sg, ec2.Port.tcp(5432), `${key} タスクから`);
    }
    // backup は大阪の S3 へ書く（443 は上で許可済み）。smoke はテスト用リスナーへ（NAT 経由で ALB の公開 IP）。
    sgs.smoke.addEgressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(TEST_LISTENER_PORT),
      'テスト用リスナー（NAT 経由）',
    );

    // ALB ↔ app
    this.albSg.addEgressRule(sgs.app, ec2.Port.tcp(APP_PORT), 'app タスクへ');
    sgs.app.addIngressRule(this.albSg, ec2.Port.tcp(APP_PORT), 'ALB から');

    // ---- SEC-033（判断待ち。既定オフ）：インターフェース型エンドポイント ----
    if (cfg.interfaceEndpoints) this.addInterfaceEndpoints(cfg);
    if (cfg.dnsFirewall) this.addDnsFirewall(cfg);
  }

  /** ECR・Secrets Manager・CloudWatch Logs・KMS・SSM メッセージ（ECS Exec）。自アカウントの主体に限る。 */
  private addInterfaceEndpoints(cfg: EnvConfig): void {
    const epSg = new ec2.SecurityGroup(this, 'EndpointSg', {
      vpc: this.vpc,
      description: 'VPC endpoints: 443 from inside the VPC only',
      allowAllOutbound: false,
    });
    epSg.addIngressRule(ec2.Peer.ipv4(cfg.vpcCidr), ec2.Port.tcp(443), 'VPC 内から');
    const services: Record<string, ec2.InterfaceVpcEndpointAwsService> = {
      EcrApi: ec2.InterfaceVpcEndpointAwsService.ECR,
      EcrDkr: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
      SecretsManager: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      Logs: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
      Kms: ec2.InterfaceVpcEndpointAwsService.KMS,
      SsmMessages: ec2.InterfaceVpcEndpointAwsService.SSM_MESSAGES,
    };
    for (const [id, service] of Object.entries(services)) {
      const ep = this.vpc.addInterfaceEndpoint(id, {
        service,
        subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
        securityGroups: [epSg],
        privateDnsEnabled: true,
      });
      // エンドポイントのポリシー：自アカウントの主体だけ（SEC-033）
      ep.addToPolicy(
        new iam.PolicyStatement({
          principals: [new iam.AnyPrincipal()],
          actions: ['*'],
          resources: ['*'],
          conditions: { StringEquals: { 'aws:PrincipalAccount': cfg.account } },
        }),
      );
    }
  }

  /**
   * DNS Firewall（許可リスト方式）：AWS のサービス（*.amazonaws.com）と漏えいパスワードの照会先
   * （api.pwnedpasswords.com。ADR-010 6. SEC-033・ADR-003、C-09・Q-06 の決定）だけ名前を引ける。
   * 照会先を許可リストに入れる理由：app タスクの外向きの許可先に含めると決めたため（NAT 経由）。
   */
  private addDnsFirewall(cfg: EnvConfig): void {
    const allow = new r53r.CfnFirewallDomainList(this, 'AllowDomains', {
      name: `${cfg.prefix}-allow`,
      domains: ['*.amazonaws.com', 'amazonaws.com', 'api.pwnedpasswords.com'],
    });
    const blockAll = new r53r.CfnFirewallDomainList(this, 'BlockAllDomains', {
      name: `${cfg.prefix}-block-all`,
      domains: ['*'],
    });
    const group = new r53r.CfnFirewallRuleGroup(this, 'DnsFirewallRules', {
      name: `${cfg.prefix}-dns-firewall`,
      firewallRules: [
        {
          priority: 100,
          action: 'ALLOW',
          firewallDomainListId: allow.attrId,
        },
        {
          priority: 200,
          action: 'BLOCK',
          blockResponse: 'NXDOMAIN',
          firewallDomainListId: blockAll.attrId,
        },
      ],
    });
    new r53r.CfnFirewallRuleGroupAssociation(this, 'DnsFirewallAssoc', {
      firewallRuleGroupId: group.attrId,
      vpcId: this.vpc.vpcId,
      priority: 101,
      name: `${cfg.prefix}-dns-firewall`,
    });
  }
}
