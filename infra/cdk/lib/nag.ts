/**
 * cdk-nag（AwsSolutions）の検査と、理由つきの確認済み（acknowledge）の一覧（ADR-006・010：最小権限から外れる設定を検出する）。
 *
 * 方針：検査は常に有効にし（未確認の指摘があれば synth が失敗する）、意図して残す指摘だけを、理由つきで確認済みにする。
 * 理由は security-auditor・code-reviewer の CDK レビューの入力になる。判断待ちの項目は理由に「判断待ち」と書く。
 *
 * 確認済みは「スタック × 規則 ID」の単位だが（cdk-nag v3 の仕様の都合）、**外した資源の構成パスの一覧**を
 * スナップショット（test/__snapshots__/nag-acknowledged-*.txt）に残し、試験で照合する（RV6-005）。
 * あとから足したワイルドカードの権限などが確認済みの規則に紛れ込むと、スナップショットが変わって試験が失敗し、
 * 差分をレビューで見られる（スナップショットを更新するのは、理由を確かめた人）。
 */
import * as cdk from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import type { EnvironmentStacks } from './environment.js';
import type { LogArchiveStack, OrganizationStack } from './organization-stack.js';

interface Ack {
  id: string;
  reason: string;
}

const IAM5_SERVICE =
  'このシステムで使うサービスに限った許可（ADR-010 3. の 4.）。CloudFormation が作る資源の名前・ARN は事前に決められないため、' +
  'サービス内のワイルドカードは避けられない。IAM の変更は権限の境界つきのロールの作成だけ。IAM Identity Center・Organizations・CloudTrail は許可せず明示的に拒否している';

const COMMON: Record<keyof EnvironmentStacks, Ack[]> = {
  prereq: [{ id: 'AwsSolutions-IAM5', reason: IAM5_SERVICE }],
  network: [
    {
      id: 'AwsSolutions-EC23',
      reason:
        'ALB のセキュリティグループの 443・80 は、インターネット向けの入口として意図したもの。8443 は NAT の固定 IP だけ。タスク・DB には入口がない',
    },
  ],
  data: [
    {
      id: 'AwsSolutions-RDS11',
      reason:
        'DB は隔離サブネットにあり、セキュリティグループはタスクのグループからだけ。既定のポートのままでも到達できる経路がないため、ポートの変更は行わない',
    },
    {
      id: 'AwsSolutions-SMG4',
      reason:
        '値は人が登録する入れ物。DB ロールのパスワードは運用手順書の手順（app_user・app_owner・app_backup の ALTER ROLE と値の更新、' +
        'タスクの入れ替え）で更新し、HMAC 鍵・TOTP 暗号化鍵は鍵 ID を足す手順で更新する。自動のローテーションは、アプリの再起動を伴うため入れない（判断待ち：頻度は運用手順書で決める）',
    },
  ],
  app: [
    {
      id: 'AwsSolutions-IAM5',
      reason:
        'ssmmessages（ECS Exec）・ecr:GetAuthorizationToken は資源を指定できない。ログのストリーム（ロググループ ARN の :*）・ECR のリポジトリ配下は、名前を事前に決められない。' +
        'スケジューラー・実行ロールは、対象のタスク定義・ロググループに限っている',
    },
    {
      id: 'AwsSolutions-IAM4',
      reason:
        'ECS のブルー/グリーンが ALB のルールを操作するための AWS 管理のロール用ポリシー（ECS が要求。CDK が自動で付ける）',
    },
    {
      id: 'AwsSolutions-ECS2',
      reason:
        '環境変数は秘密でない設定（BUILD_ID・ポート・ログの水準など）だけ。秘密は Secrets Manager から注入している（secrets）',
    },
    {
      id: 'AwsSolutions-S1',
      reason:
        'ALB のアクセスログの保存先のバケット自身。読み取りは ProdAudit だけで、書き込みは ELB のログ配信だけ',
    },
    {
      id: 'AwsSolutions-SQS3',
      reason:
        'Scheduler の起動失敗の送り先（DLQ）そのもの。DLQ の DLQ は作らない。メッセージが1件でもあればアラーム（monitoring の scheduler-dlq）',
    },
    {
      id: 'AwsSolutions-SF2',
      reason:
        'migrate・smoke のステートマシンは状態1つの起動役で、AWS のサービスの呼び出しの経路を追う価値が低い。実行の記録は CloudWatch Logs（ALL）と CloudTrail に残る。X-Ray を有効にすると権限の境界・実行ロールに xray の権限を足す必要があるため入れない',
    },
  ],
  access: [
    {
      id: 'AwsSolutions-IAM5',
      reason:
        '資源を絞れない操作（ecr:GetAuthorizationToken・ecs:RegisterTaskDefinition。ADR-010 3. の補足）、ログのストリームの :*、' +
        '復元用ロールの RDS・Backup の復元の対象（復旧ポイント・DB は復元のたびに ID が変わる。引き受けは ProdRestore・BreakGlass だけ）',
    },
    {
      id: 'AwsSolutions-IAM4',
      reason:
        'AWS Backup のサービスロールの AWS 管理ポリシー（AWS Backup がバックアップ・復元に必要な権限。公式の手順）',
    },
  ],
  monitoring: [
    {
      id: 'AwsSolutions-IAM5',
      reason:
        'ログのストリーム・Synthetics・検知の Lambda のログ出力（ロググループ配下）。検知の Lambda の ECS の操作は migrate・smoke の版／このクラスターのタスクに限っている',
    },
    {
      id: 'AwsSolutions-IAM4',
      reason: 'Lambda の基本の実行ロール（ログ出力だけ。CDK が自動で付ける）',
    },
    {
      id: 'AwsSolutions-L1',
      reason:
        'CDK が内部で使うログのリソースポリシー用のカスタムリソースの Lambda（ランタイムは CDK が管理）。検知の Lambda は最新の Node.js を使っている',
    },
    {
      id: 'AwsSolutions-S1',
      reason: '外形監視の実行結果（稼働率の集計用）のバケット。個人情報・秘密を含まない。1年で削除',
    },
    {
      id: 'AwsSolutions-SQS3',
      reason:
        '監査ログの写しの Lambda の失敗の送り先（DLQ）そのもの。メッセージが1件でもあればアラーム（audit-mirror-dlq）',
    },
  ],
  backupOsaka: [
    {
      id: 'AwsSolutions-S1',
      reason:
        '論理バックアップのバケット。GetObject は復元用のロール・復元用の接続元 IP だけに限っている。アクセスの記録（CloudTrail のデータイベント）の要否と費用は判断待ち（監査役の判断）',
    },
  ],
  backup: [],
};

/**
 * cdk-nag の結果から、確認済み（理由つき）の指摘を除く検証プラグイン。
 * cdk-nag v3 の acknowledge は「規則 ID＋指摘 ID」の1件ずつ（IAM5 は Action::…・Resource::… ごと）で、アカウント ID や
 * トークンを含む ID は書き並べられないため、スタック単位・規則 ID（括弧の前）単位で確認済みにする。
 * 未確認の指摘が1件でもあれば synth が失敗する（検査は常に有効）。
 */
export class AcknowledgingPlugin implements cdk.IPolicyValidationPlugin {
  /** 直近の検証で、確認済みとして外した指摘（規則 ID と構成パス）。スナップショットの試験が使う。 */
  suppressed: Array<{ ruleId: string; path: string }> = [];
  readonly name: string;
  readonly version?: string;
  readonly ruleIds?: string[];

  constructor(
    private readonly inner: AwsSolutionsChecks,
    private readonly acks: ReadonlyArray<{ stackName: string; ruleId: string }>,
  ) {
    this.name = inner.name;
    this.version = inner.version;
    this.ruleIds = inner.ruleIds;
  }

  validate(context: cdk.IPolicyValidationContext): cdk.PolicyValidationPluginReport {
    const report = this.inner.validate(context);
    const violations: cdk.PolicyViolation[] = [];
    this.suppressed = [];
    for (const v of report.violations) {
      const baseId = v.ruleName.split('[')[0] ?? v.ruleName;
      const remaining = v.violatingResources.filter((r) => {
        const acked = this.acks.some(
          (a) => a.ruleId === baseId && (r.constructPath ?? '').startsWith(`${a.stackName}/`),
        );
        if (acked) this.suppressed.push({ ruleId: v.ruleName, path: r.constructPath ?? '' });
        return !acked;
      });
      if (remaining.length > 0) violations.push({ ...v, violatingResources: remaining });
    }
    return { ...report, success: violations.length === 0, violations };
  }
}

/** stg だけで確認済みにする指摘（基本設計 7章：stg は Single-AZ・削除保護なしの小さい構成）。prod では確認済みにしない。 */
const STG_ONLY: Partial<Record<keyof EnvironmentStacks, Ack[]>> = {
  data: [
    {
      id: 'AwsSolutions-RDS3',
      reason:
        'stg は Single-AZ（ADR-006・基本設計 7章。費用のため。可用性 99.5% の根拠は prod の Multi-AZ）。性能試験の間だけ prod と同じ構成に上げる',
    },
    {
      id: 'AwsSolutions-RDS10',
      reason:
        'stg の DB は試験用データだけで、作り直せる（削除時はスナップショットを残す）。prod は削除保護を有効にしている',
    },
  ],
};

/** 組織（管理アカウント・ログアーカイブ）の確認済みの指摘（RV6-006）。 */
const ORG: { management: Ack[]; logArchive: Ack[] } = {
  // 管理アカウントのスタック：検査の指摘は0件（許可セットのインラインポリシーは文書で、IAM の規則の対象外。試験 org.test.ts が内容を検査する）
  management: [],
  logArchive: [
    {
      id: 'AwsSolutions-S1',
      reason:
        '組織の証跡の保存先（ログアーカイブ）のバケット自身。書き込みは CloudTrail だけ（バケットポリシー）で、' +
        'コンプライアンスモードのオブジェクトロック（1年）がある。アクセスログは判断待ち（監査役。環境構成.md の判断待ち 11.1）',
    },
  ],
};

/** すべてのスタックに cdk-nag の検査を付け、確認済みの指摘（理由つき。上の一覧）を除く。 */
export function registerNag(
  app: cdk.App,
  stacks: EnvironmentStacks,
  isProd: boolean,
): AcknowledgingPlugin {
  const acks: Array<{ stackName: string; ruleId: string }> = [];
  const sources = isProd ? [COMMON] : [COMMON, STG_ONLY];
  for (const source of sources) {
    for (const [name, list] of Object.entries(source) as Array<[keyof EnvironmentStacks, Ack[]]>) {
      for (const a of list) acks.push({ stackName: stacks[name].stackName, ruleId: a.id });
    }
  }
  const plugin = new AcknowledgingPlugin(new AwsSolutionsChecks(app), acks);
  cdk.Validations.of(app).addPlugins(plugin);
  return plugin;
}

/** 組織のスタック（env=org）にも cdk-nag を付ける（RV6-006）。 */
export function registerOrgNag(
  app: cdk.App,
  stacks: { organization: OrganizationStack; logArchive: LogArchiveStack },
): AcknowledgingPlugin {
  const acks: Array<{ stackName: string; ruleId: string }> = [];
  for (const a of ORG.management) {
    acks.push({ stackName: stacks.organization.stackName, ruleId: a.id });
  }
  for (const a of ORG.logArchive) {
    acks.push({ stackName: stacks.logArchive.stackName, ruleId: a.id });
  }
  const plugin = new AcknowledgingPlugin(new AwsSolutionsChecks(app), acks);
  cdk.Validations.of(app).addPlugins(plugin);
  return plugin;
}
