import { Match } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildEnv, type Built } from './helpers.js';

let prod: Built;
let stg: Built;
beforeAll(() => {
  prod = buildEnv('prod');
  stg = buildEnv('stg');
});

describe('ネットワーク（公開範囲・セキュリティグループ）', () => {
  it('VPC は2AZ・NAT は1つ（ADR-004）。サブネットは公開・アプリ用・DB 用（隔離）', () => {
    const t = prod.t.network;
    t.resourceCountIs('AWS::EC2::NatGateway', 1);
    t.resourceCountIs('AWS::EC2::Subnet', 6);
    t.resourcePropertiesCountIs('AWS::EC2::Subnet', { MapPublicIpOnLaunch: true }, 0);
    // NAT の固定 IP は自分で確保する（テスト用リスナーの許可元に使うため）
    t.resourceCountIs('AWS::EC2::EIP', 1);
  });

  it('NAT を2つにできる（パラメータ。AZ 障害に強くする場合）', () => {
    const two = buildEnv('stg', { natGateways: '2' });
    two.t.network.resourceCountIs('AWS::EC2::NatGateway', 2);
  });

  it('DB のセキュリティグループは、タスクのセキュリティグループからの 5432 だけ（CIDR の入口なし）', () => {
    const t = prod.t.network;
    const ingress = Object.values(t.findResources('AWS::EC2::SecurityGroupIngress'));
    const db = ingress.filter(
      (r) => (r['Properties'] as Record<string, unknown>)['FromPort'] === 5432,
    );
    // app・migrate・ops・backup・purge・restore（復元の作業の入れ物）
    expect(db).toHaveLength(6);
    for (const r of db) {
      const p = r['Properties'] as Record<string, unknown>;
      expect(p['SourceSecurityGroupId']).toBeDefined();
      expect(p['CidrIp']).toBeUndefined();
    }
    const sgs = t.findResources('AWS::EC2::SecurityGroup');
    const dbSg = Object.entries(sgs).find(([id]) => id.startsWith('DbSg'));
    expect(dbSg).toBeDefined();
    expect(
      (dbSg?.[1]['Properties'] as Record<string, unknown>)['SecurityGroupIngress'],
    ).toBeUndefined();
  });

  it('ALB だけがインターネットに開く（443・80）。テスト用 8443 は NAT の固定 IP の /32 だけで、全開放しない', () => {
    const t = prod.t.network;
    const sgs = t.findResources('AWS::EC2::SecurityGroup');
    const alb = Object.entries(sgs).find(([id]) => id.startsWith('AlbSg'))?.[1]['Properties'] as {
      SecurityGroupIngress: Array<{ FromPort: number; CidrIp: unknown }>;
    };
    const open = alb.SecurityGroupIngress.filter((r) => r.CidrIp === '0.0.0.0/0').map(
      (r) => r.FromPort,
    );
    expect(open.sort((a, b) => a - b)).toEqual([80, 443]);
    const testRule = alb.SecurityGroupIngress.filter((r) => r.FromPort === 8443);
    expect(testRule).toHaveLength(1);
    expect(JSON.stringify(testRule[0]?.CidrIp)).toContain('/32');
    // タスク・DB・その他のセキュリティグループに、インターネットからの入口がない
    for (const [id, r] of Object.entries(sgs)) {
      if (id.startsWith('AlbSg')) continue;
      const ing =
        (r['Properties'] as { SecurityGroupIngress?: unknown[] }).SecurityGroupIngress ?? [];
      expect(JSON.stringify(ing)).not.toContain('0.0.0.0/0');
    }
  });

  it('タスクの外向きは 443（と DB の 5432・テスト用の 8443）だけ。全許可（-1）がない（SEC-033）', () => {
    const t = prod.t.network;
    const sgs = t.findResources('AWS::EC2::SecurityGroup');
    for (const [id, r] of Object.entries(sgs)) {
      const eg = (
        r['Properties'] as {
          SecurityGroupEgress?: Array<{ IpProtocol: string; FromPort?: number }>;
        }
      ).SecurityGroupEgress;
      if (!eg) continue;
      // allowAllOutbound=false のとき、CDK は「全拒否」の疑似ルール（255.255.255.255/32 の protocol -1）を入れる。これは許可にならない
      for (const rule of eg) {
        if (rule.IpProtocol === '-1' || JSON.stringify(rule).includes('255.255.255.255/32')) {
          // 「全拒否」の疑似ルール（255.255.255.255/32）。許可にはならない
          expect(JSON.stringify(rule)).toContain('255.255.255.255/32');
        } else {
          expect([443, 5432, 8443, 3000]).toContain(rule.FromPort);
        }
      }
      expect(id).toBeTruthy();
    }
  });

  it('アプリのポートは ALB のセキュリティグループからだけ受け付ける', () => {
    const t = prod.t.network;
    const ingress = Object.values(t.findResources('AWS::EC2::SecurityGroupIngress')).filter(
      (r) => (r['Properties'] as Record<string, unknown>)['FromPort'] === 3000,
    );
    expect(ingress).toHaveLength(1);
    expect(JSON.stringify(ingress[0])).toContain('AlbSg');
  });

  it('S3 ゲートウェイエンドポイントと、拒否のフローログ（1年）', () => {
    const t = prod.t.network;
    t.hasResourceProperties('AWS::EC2::VPCEndpoint', { VpcEndpointType: 'Gateway' });
    t.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: 365 });
    t.hasResourceProperties('AWS::EC2::FlowLog', { TrafficType: 'REJECT' });
  });

  it('S3 ゲートウェイエンドポイントのポリシー：このアカウントの S3 の資源だけ（aws:ResourceAccount）。ECR の層（AWS 管理のバケット）の取得だけ足す（SEC-033 の補足）', () => {
    const ep = Object.values(prod.t.network.findResources('AWS::EC2::VPCEndpoint')).find(
      (r) => (r['Properties'] as Record<string, any>)['VpcEndpointType'] === 'Gateway',
    );
    const doc = (ep?.['Properties'] as Record<string, any>)['PolicyDocument'];
    const own = doc.Statement.find((x: any) => x.Sid === 'OwnAccountBucketsOnly');
    expect(own.Effect).toBe('Allow');
    expect(own.Condition).toEqual({ StringEquals: { 'aws:ResourceAccount': '222222222222' } });
    const ecr = doc.Statement.find((x: any) => x.Sid === 'EcrImageLayers');
    expect(ecr.Action).toBe('s3:GetObject');
    expect(JSON.stringify(ecr.Resource)).toContain('prod-ap-northeast-1-starport-layer-bucket');
    // 条件なしの全許可の文がない
    for (const x of doc.Statement) expect(x.Resource === '*' && !x.Condition).toBe(false);
  });

  it('SEC-033（判断待ち）：インターフェース型エンドポイントは既定でオフ。オンにすると6個、自アカウントの主体に限る', () => {
    prod.t.network.resourcePropertiesCountIs(
      'AWS::EC2::VPCEndpoint',
      { VpcEndpointType: 'Interface' },
      0,
    );
    const on = buildEnv('prod', { interfaceEndpoints: 'true' });
    on.t.network.resourcePropertiesCountIs(
      'AWS::EC2::VPCEndpoint',
      { VpcEndpointType: 'Interface' },
      6,
    );
    on.t.network.hasResourceProperties('AWS::EC2::VPCEndpoint', {
      VpcEndpointType: 'Interface',
      PolicyDocument: Match.objectLike({
        Statement: [
          Match.objectLike({
            Condition: { StringEquals: { 'aws:PrincipalAccount': '222222222222' } },
          }),
        ],
      }),
    });
  });

  it('SEC-033（判断待ち）：DNS Firewall はオフが既定。オンの許可リストに漏えい照会先（api.pwnedpasswords.com）を含める', () => {
    expect(
      Object.keys(prod.t.network.findResources('AWS::Route53Resolver::FirewallDomainList')),
    ).toHaveLength(0);
    const on = buildEnv('prod', { dnsFirewall: 'true' });
    on.t.network.hasResourceProperties('AWS::Route53Resolver::FirewallDomainList', {
      Domains: Match.arrayWith(['api.pwnedpasswords.com']),
    });
  });

  it('stg と prod は同じ形で、パラメータだけが違う', () => {
    expect(Object.keys(stg.t.network.findResources('AWS::EC2::Subnet'))).toHaveLength(6);
    expect(stg.cfg.vpcCidr).not.toBe(prod.cfg.vpcCidr);
  });
});

describe('データ層（RDS・鍵・シークレット・ログ）', () => {
  it('RDS：暗号化・非公開・IAM 認証・マスターパスワードは RDS が Secrets Manager で管理', () => {
    prod.t.data.hasResourceProperties('AWS::RDS::DBInstance', {
      StorageEncrypted: true,
      PubliclyAccessible: false,
      EnableIAMDatabaseAuthentication: true,
      ManageMasterUserPassword: true,
      Engine: 'postgres',
      EngineVersion: Match.stringLikeRegexp('^17'),
    });
    // マスターのパスワードをテンプレートに持たない
    const db = Object.values(prod.t.data.findResources('AWS::RDS::DBInstance'))[0];
    expect((db?.['Properties'] as Record<string, unknown>)['MasterUserPassword']).toBeUndefined();
  });

  it('prod：Multi-AZ・db.t4g.medium・削除保護・Retain。stg：Single-AZ・db.t4g.small・削除保護なし（基本設計 7章）', () => {
    prod.t.data.hasResource('AWS::RDS::DBInstance', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({
        MultiAZ: true,
        DBInstanceClass: 'db.t4g.medium',
        DeletionProtection: true,
      }),
    });
    stg.t.data.hasResource('AWS::RDS::DBInstance', {
      DeletionPolicy: 'Snapshot',
      Properties: Match.objectLike({
        MultiAZ: false,
        DBInstanceClass: 'db.t4g.small',
        DeletionProtection: false,
      }),
    });
  });

  it('バックアップ：保持14日、23:00〜23:30（日本時間）。保守は月曜 2:00〜2:30（日本時間）で保守時間帯の中（ADR-004）', () => {
    prod.t.data.hasResourceProperties('AWS::RDS::DBInstance', {
      BackupRetentionPeriod: 14,
      PreferredBackupWindow: '14:00-14:30',
      PreferredMaintenanceWindow: 'Sun:17:00-Sun:17:30',
      CopyTagsToSnapshot: true,
    });
  });

  it('RDS は隔離サブネット（DB 用）に置き、DB のセキュリティグループだけを付ける', () => {
    prod.t.data.hasResourceProperties('AWS::RDS::DBSubnetGroup', Match.anyValue());
    const db = Object.values(prod.t.data.findResources('AWS::RDS::DBInstance'))[0];
    expect(JSON.stringify(db)).toContain('DbSg');
  });

  it('パラメータグループ：TLS 必須（rds.force_ssl=1）・pgaudit・app_ops 用に値を伏せる設定', () => {
    prod.t.data.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Family: 'postgres17',
      Parameters: Match.objectLike({
        'rds.force_ssl': '1',
        shared_preload_libraries: 'pgaudit',
        'pgaudit.log_parameter': 'off',
      }),
    });
  });

  it('パラメータグループ：バインドパラメータの値をログに出さない（log_parameter_max_length(_on_error)=0。SEC-116）', () => {
    prod.t.data.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Parameters: Match.objectLike({
        log_parameter_max_length: '0',
        log_parameter_max_length_on_error: '0',
      }),
    });
    stg.t.data.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Parameters: Match.objectLike({
        log_parameter_max_length: '0',
        log_parameter_max_length_on_error: '0',
      }),
    });
  });

  it('DbiResourceId を出力する（rds-db:connect の資源を1つの DB に限る入力。SEC-119）', () => {
    const outs = prod.t.data.toJSON()['Outputs'] as Record<string, unknown>;
    expect(Object.keys(outs)).toContain('DbResourceId');
  });

  it('PostgreSQL のログ（pgaudit を含む）は専用の鍵・1年で CloudWatch Logs へ。アプリのログより長く残す', () => {
    prod.t.data.hasResourceProperties('AWS::RDS::DBInstance', {
      EnableCloudwatchLogsExports: Match.arrayWith(['postgresql']),
    });
    prod.t.data.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/aws/rds/instance/koutei-prod-db/postgresql',
      RetentionInDays: 365,
      KmsKeyId: Match.anyValue(),
    });
    prod.t.data.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/koutei-prod/audit',
      RetentionInDays: 365,
      KmsKeyId: Match.anyValue(),
    });
    prod.t.data.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/koutei-prod/ecs-exec',
      RetentionInDays: 365,
      KmsKeyId: Match.anyValue(),
    });
  });

  it('監査系の鍵：ルートへの委任なし。復号は ProdAudit だけ。鍵の管理者は CloudFormation の実行ロール（SEC-031・036）', () => {
    const keys = prod.t.data.findResources('AWS::KMS::Key');
    const audit = Object.values(keys).find((k) =>
      JSON.stringify(k).includes('ProdAudit'),
    ) as Record<string, unknown>;
    expect(audit).toBeDefined();
    const text = JSON.stringify(audit);
    expect(text).not.toContain(':root');
    expect(text).toContain('cdk-hnb659fds-cfn-exec-role-222222222222-ap-northeast-1');
    expect(text).toContain('AWSReservedSSO_ProdAudit_*');
    const props = audit['Properties'] as {
      KeyPolicy: { Statement: Array<Record<string, unknown>> };
      EnableKeyRotation: boolean;
    };
    expect(props.EnableKeyRotation).toBe(true);
    const decrypt = props.KeyPolicy.Statement.filter((s) =>
      JSON.stringify(s['Action']).includes('kms:Decrypt'),
    );
    // Decrypt を持つのは CloudWatch Logs のサービス（暗号化の文脈つき）と ProdAudit だけ
    expect(decrypt).toHaveLength(2);
    // 鍵は削除されない（Retain）
    expect((audit as { DeletionPolicy: string }).DeletionPolicy).toBe('Retain');
  });

  it('すべての鍵でローテーションが有効', () => {
    for (const k of Object.values(prod.t.data.findResources('AWS::KMS::Key'))) {
      expect((k['Properties'] as { EnableKeyRotation: boolean }).EnableKeyRotation).toBe(true);
    }
  });

  it('シークレットは「入れ物」だけ（値・生成式を持たない＝リポジトリにもテンプレートにも値がない）。6個・鍵付き・Retain', () => {
    const secrets = Object.values(prod.t.data.findResources('AWS::SecretsManager::Secret'));
    // マスターのシークレットは RDS が管理するため、CDK のテンプレートにあるのは6個だけ
    expect(secrets).toHaveLength(6);
    for (const s of secrets) {
      const p = s['Properties'] as Record<string, unknown>;
      expect(p['SecretString']).toBeUndefined();
      expect(p['GenerateSecretString']).toBeUndefined();
      expect(p['KmsKeyId']).toBeDefined();
      expect((s as { DeletionPolicy: string }).DeletionPolicy).toBe('Retain');
    }
    const names = secrets.map((s) => (s['Properties'] as { Name: string }).Name).sort();
    expect(names).toContain('koutei-prod/db/app-owner-url');
    expect(names).toContain('koutei-prod/app/totp-encryption-keys');
  });

  it('テンプレート全体に、パスワード・鍵らしい値が埋め込まれていない', () => {
    for (const b of [prod, stg]) {
      for (const t of Object.values(b.t)) {
        const text = JSON.stringify(t.toJSON());
        expect(text).not.toMatch(/postgres(ql)?:\/\/[^"]*:[^"@]+@/);
        expect(text).not.toMatch(/AKIA[0-9A-Z]{16}/);
        expect(text).not.toMatch(/-----BEGIN/);
      }
    }
  });
});
