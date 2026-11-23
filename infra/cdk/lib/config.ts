/**
 * 環境ごとの設定（stg・prod・組織）。
 *
 * 値は CDK のコンテキスト（`-c key=value`）または環境変数から受け取る。リポジトリには置かない。
 * 仮の値（アカウント ID 111111111111 など）は **synth・単体試験専用**で、`allowPlaceholders=true`
 * のときだけ使える。実際のデプロイでは、すべて実値を渡さないと synth が失敗する。
 */

export type EnvName = 'stg' | 'prod';

/** 東京（本番・stg）と大阪（バックアップ）だけ（NFR-025）。 */
export const PRIMARY_REGION = 'ap-northeast-1';
export const BACKUP_REGION = 'ap-northeast-3';

/** synth・試験だけに使う仮の値。実在しない値にしてある（RFC 2606 の予約ドメイン、ダミーの12桁）。 */
export const PLACEHOLDER = {
  accounts: {
    stg: '111111111111',
    prod: '222222222222',
    management: '333333333333',
    logArchive: '444444444444',
  },
  domain: { stg: 'stg.koutei.example.invalid', prod: 'koutei.example.invalid' },
  imageDigest: `sha256:${'0'.repeat(64)}`,
  githubRepo: 'example-org/example-repo',
  email: 'ops@example.invalid',
  ssoInstanceArn: 'arn:aws:sso:::instance/ssoins-0000000000000000',
  ouId: 'ou-0000-00000000',
  nat: '203.0.113.10/32', // 文書用の予約アドレス（RFC 5737）
} as const;

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`設定が正しくありません：${problems.join('、')}`);
    this.name = 'ConfigError';
  }
}

export interface EnvConfig {
  envName: EnvName;
  isProd: boolean;
  /** リソース名の接頭辞（例：koutei-prod）。 */
  prefix: string;
  account: string;
  region: string;
  backupRegion: string;
  /** CDK の bootstrap の修飾子（既定 hnb659fds）。 */
  bootstrapQualifier: string;
  /** IAM Identity Center のホームリージョン（許可セットのロールのパスに入る）。 */
  ssoRegion: string;

  // ネットワーク
  vpcCidr: string;
  /** NAT ゲートウェイの数（ADR-004：1つで始める。2にすると AZ 障害に強い）。 */
  natGateways: number;
  /** SEC-033：インターフェース型 VPC エンドポイント（月約+1.5万円。判断待ち。既定はオフ）。 */
  interfaceEndpoints: boolean;
  /** SEC-033：Route 53 Resolver DNS Firewall（許可リスト方式。判断待ち。既定はオフ）。 */
  dnsFirewall: boolean;
  /** SEC-034：AWS WAF（マネージドルール＋ログインのレート制限）。費用と合わせて判断待ち。既定はオフ。 */
  wafEnabled: boolean;

  // DB
  dbInstanceClass: string;
  dbMultiAz: boolean;
  dbAllocatedStorageGiB: number;
  dbMaxAllocatedStorageGiB: number;
  dbBackupRetentionDays: number;

  // アプリ
  desiredCount: number;
  cpu: number;
  memoryMiB: number;
  /** ブルー/グリーンの待機時間（分。ADR-006：例 15 分）。 */
  bakeTimeMinutes: number;

  // 入口
  domainName: string;
  certificateArn: string;
  hostedZoneId: string | undefined;
  hostedZoneName: string | undefined;
  /** テスト用リスナー（8443）へ追加で許可する接続元（作業者の IP。リリース作業の間だけ。通常は空）。 */
  testListenerExtraCidrs: string[];

  // デプロイの設定
  /**
   * app 用とジョブ用で、イメージのダイジェストと buildId を分ける（RV6-001。ADR-006 追記案）。
   * app のタスク定義だけが appImageDigest・appBuildId を使い、migrate・smoke・ops・backup・purge・restore は
   * jobsImageDigest・jobsBuildId を使う（smoke の期待値は jobsBuildId＝新しい版）。ダイジェストは sha256:…
   * （手入力せず、main のビルドの出力から渡す。SEC-038）。buildId は 1〜64文字（本番は必須）。
   */
  appImageDigest: string;
  jobsImageDigest: string;
  appBuildId: string;
  jobsBuildId: string;
  githubRepo: string;
  /** GitHub の environment 名（OIDC の sub に固定する。ADR-006・010）。 */
  githubReleaseEnvironment: string;
  githubInfraEnvironment: string;
  createOidcProvider: boolean;
  /**
   * OIDC の信頼を強める追加の条件（SEC-124。任意。本番では設定を推奨）。
   * githubRepositoryId：リポジトリの数値 ID（名前の付け替え・同名の別リポジトリを防ぐ。repository_id）。
   * github*WorkflowRef：ロールを引き受けてよいワークフロー（job_workflow_ref。例：組織/リポジトリ/.github/workflows/release.yml@refs/heads/main）。
   */
  githubRepositoryId: string | undefined;
  githubReleaseWorkflowRef: string | undefined;
  githubInfraWorkflowRef: string | undefined;
  /** 本番 DB の DbiResourceId（db-…。DataStack の出力 DbResourceId）。rds-db:connect の資源を1つの DB に限る（SEC-119）。 */
  dbResourceId: string | undefined;

  // 通知（Parameter Store の値を CI が読み、コンテキストで渡す。リポジトリには置かない。SEC-027）
  opsEmails: string[];
  adminEmails: string[];
  createGuardDutyDetector: boolean;

  /** TOTP の暗号化鍵の鍵 ID（シークレット totp-encryption-keys の中の ID。鍵の更新で増やす。RV6-013 c）。 */
  totpEncryptionKeyId: number;

  // 監視
  canaryIntervalMinutes: number;
  /** 外形監視でログイン画面に含まれていることを確かめる文字。 */
  canaryExpectedText: string;

  // バックアップ
  crossRegionBackup: boolean;
  /** ボールトロック（コンプライアンスモード。有効にすると取り消せないため、prod だけ）。 */
  vaultLock: boolean;
  /** 復元用の取得を許す接続元（復元用の一時タスクの NAT の固定 IP。SEC-035 ②）。 */
  restoreSourceCidrs: string[];

  // 削除保護
  deletionProtection: boolean;
}

export interface OrgConfig {
  managementAccount: string;
  logArchiveAccount: string;
  stgAccount: string;
  prodAccount: string;
  region: string;
  ssoRegion: string;
  ssoInstanceArn: string;
  /** SCP を付ける対象（組織のルート・OU の ID）。 */
  scpTargetIds: string[];
  trailBucketName: string;
}

export type Ctx = Record<string, unknown>;

const str = (ctx: Ctx, key: string): string | undefined => {
  const v = ctx[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
};

/** 真偽値。true・false・1・0 以外（誤記）は黙って false にせず、問題として積む（RV6-007 (a)）。 */
const bool = (ctx: Ctx, key: string, dflt: boolean, problems: string[]): boolean => {
  const v = str(ctx, key);
  if (v === undefined) return dflt;
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  problems.push(`${key}（true か false。「${v}」は不正）`);
  return dflt;
};

/** 整数。範囲の外・整数でない値は問題として積む（RV6-007 (b)）。 */
const int = (
  ctx: Ctx,
  key: string,
  dflt: number,
  problems: string[],
  min = Number.MIN_SAFE_INTEGER,
  max = Number.MAX_SAFE_INTEGER,
): number => {
  const v = str(ctx, key);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    problems.push(`${key}（${min}〜${max} の整数。「${v}」は不正）`);
    return dflt;
  }
  return n;
};

const list = (ctx: Ctx, key: string): string[] =>
  (str(ctx, key) ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');

/** 環境変数をコンテキストの形にまとめる（コンテキストが優先）。 */
export function contextFromEnv(ctx: Ctx, env: NodeJS.ProcessEnv): Ctx {
  const fromEnv: Ctx = {};
  const map: Record<string, string> = {
    BUILD_ID: 'buildId',
    IMAGE_DIGEST: 'imageDigest',
    APP_BUILD_ID: 'appBuildId',
    JOBS_BUILD_ID: 'jobsBuildId',
    APP_IMAGE_DIGEST: 'appImageDigest',
    JOBS_IMAGE_DIGEST: 'jobsImageDigest',
    CDK_DEPLOY_ACCOUNT: 'account',
    DOMAIN_NAME: 'domainName',
    CERTIFICATE_ARN: 'certificateArn',
    OPS_EMAILS: 'opsEmails',
    ADMIN_EMAILS: 'adminEmails',
    GITHUB_REPOSITORY_SLUG: 'githubRepo',
    GITHUB_REPOSITORY_ID: 'githubRepositoryId',
  };
  for (const [from, to] of Object.entries(map)) {
    const v = env[from];
    if (v !== undefined && v !== '') fromEnv[to] = v;
  }
  return { ...fromEnv, ...ctx };
}

// リリースのビルド ID（stg・prod。RV6-032）：12〜64文字の英数字・._- で、末尾が7桁以上の小文字の16進（コミットのハッシュ）。
// 短い・ありふれた値（1・1.0.0・v2）は、画面の JS の中の依存の版の文字列と偶然一致し、取り違えた版が smoke を通りうる。
export const BUILD_ID_RE = /^(?=[A-Za-z0-9._-]{12,64}$)[A-Za-z0-9._-]*[0-9a-f]{7}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const ACCOUNT_RE = /^\d{12}$/;
const WORKFLOW_REF_RE =
  /^[\w.-]+\/[\w.-]+\/\.github\/workflows\/[\w.-]+\.ya?ml@refs\/heads\/[\w./-]+$/;
const DB_RESOURCE_ID_RE = /^db-[A-Z0-9]{26}$/;

/** IPv4 の /32（1つのアドレス）だけ。各桁 0〜255（RV6-007 (c)・SEC-112）。 */
export function isIpv4Host32(c: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/32$/.exec(c);
  if (!m) return false;
  const octets = m.slice(1, 5).map(Number);
  return octets.every((o) => o >= 0 && o <= 255) && octets.join('.') !== '0.0.0.0';
}

export function buildEnvConfig(
  envName: EnvName,
  rawCtx: Ctx,
  env: NodeJS.ProcessEnv = {},
): EnvConfig {
  const ctx = contextFromEnv(rawCtx, env);
  const problems: string[] = [];
  const allowPlaceholders = bool(ctx, 'allowPlaceholders', false, problems);
  const isProd = envName === 'prod';

  /** 実値が必須。仮の値は allowPlaceholders のときだけ。 */
  const required = (key: string, placeholder: string): string => {
    const v = str(ctx, key);
    if (v !== undefined) return v;
    if (allowPlaceholders) return placeholder;
    problems.push(`${key}（必須。synth・試験の仮の値は allowPlaceholders=true のときだけ）`);
    return placeholder;
  };

  const account = required('account', PLACEHOLDER.accounts[envName]);
  if (!ACCOUNT_RE.test(account)) problems.push('account（12桁の数字）');

  const region = str(ctx, 'region') ?? PRIMARY_REGION;
  if (region !== PRIMARY_REGION) problems.push(`region（${PRIMARY_REGION} のみ。NFR-025）`);

  // BUILD_ID は仮の値でごまかさない（本番は必須、stg も同じ形で設定する。ADR-006・API 編 2.4）。
  // app 用・ジョブ用を別々に渡せる。片方だけの指定は共通の buildId・imageDigest（最初のデプロイ・synth 用）で補う。
  // 実際のデプロイ（allowPlaceholders でない）では、4つを必ず別々に渡す。共通の buildId・imageDigest は使えない
  // （片方だけ共通の値で黙って補い、app とジョブが取り違えられるのを防ぐ。RV6-019）
  if (!allowPlaceholders) {
    if (str(ctx, 'buildId') !== undefined) {
      problems.push('buildId（共通の値は使えません。appBuildId・jobsBuildId を別々に渡す）');
    }
    if (str(ctx, 'imageDigest') !== undefined) {
      problems.push(
        'imageDigest（共通の値は使えません。appImageDigest・jobsImageDigest を別々に渡す）',
      );
    }
  }
  const buildIdOf = (key: 'appBuildId' | 'jobsBuildId'): string => {
    const v = str(ctx, key) ?? (allowPlaceholders ? str(ctx, 'buildId') : undefined) ?? '';
    if (v === 'dev') {
      problems.push(`${key}（dev は使えません。イメージごとに異なる値）`);
    } else if (!BUILD_ID_RE.test(v)) {
      problems.push(
        `${key}（または buildId／BUILD_ID：12〜64文字の英数字・._-で、末尾が7桁以上の小文字の16進（コミットのハッシュ）。必須）`,
      );
    }
    return v;
  };
  const appBuildId = buildIdOf('appBuildId');
  const jobsBuildId = buildIdOf('jobsBuildId');

  const digestOf = (key: 'appImageDigest' | 'jobsImageDigest'): string => {
    const v = str(ctx, key) ?? (allowPlaceholders ? str(ctx, 'imageDigest') : undefined);
    const d = v ?? (allowPlaceholders ? PLACEHOLDER.imageDigest : undefined);
    if (d === undefined) {
      problems.push(
        `${key}（または imageDigest。必須。仮の値は allowPlaceholders=true のときだけ）`,
      );
      return PLACEHOLDER.imageDigest;
    }
    if (!DIGEST_RE.test(d)) problems.push(`${key}（sha256:＋64桁の16進数。imageDigest でも同じ）`);
    return d;
  };
  const appImageDigest = digestOf('appImageDigest');
  const jobsImageDigest = digestOf('jobsImageDigest');

  const domainName = required('domainName', PLACEHOLDER.domain[envName]);
  const certificateArn = required(
    'certificateArn',
    `arn:aws:acm:${region}:${account}:certificate/00000000-0000-0000-0000-000000000000`,
  );
  if (!certificateArn.startsWith(`arn:aws:acm:${region}:`)) {
    problems.push(`certificateArn（${region} の ACM の証明書）`);
  }

  const githubRepo = required('githubRepo', PLACEHOLDER.githubRepo);
  if (!/^[\w.-]+\/[\w.-]+$/.test(githubRepo)) problems.push('githubRepo（組織/リポジトリ）');

  const opsEmails = list(ctx, 'opsEmails');
  const adminEmails = list(ctx, 'adminEmails');
  if (opsEmails.length === 0) {
    if (allowPlaceholders) opsEmails.push(PLACEHOLDER.email);
    else problems.push('opsEmails（運用担当者のメール。カンマ区切り）');
  }
  if (adminEmails.length === 0) {
    if (allowPlaceholders) adminEmails.push(PLACEHOLDER.email);
    else problems.push('adminEmails（全管理者のメール。カンマ区切り）');
  }

  const restoreSourceCidrs = list(ctx, 'restoreSourceCidrs');
  if (restoreSourceCidrs.length === 0 && isProd) {
    if (allowPlaceholders) restoreSourceCidrs.push(PLACEHOLDER.nat);
    else problems.push('restoreSourceCidrs（復元用の接続元。NAT の固定 IP の /32。SEC-035）');
  }
  const testListenerExtraCidrs = list(ctx, 'testListenerExtraCidrs');
  // 復元用の取得元・テスト用リスナーの許可は、1つのアドレス（/32）だけ（RV6-007・SEC-112）
  for (const c of [...restoreSourceCidrs, ...testListenerExtraCidrs]) {
    if (!isIpv4Host32(c)) problems.push(`CIDR（${c} は不正。IPv4 の /32（1つのアドレス）だけ）`);
  }

  const optionalMatching = (key: string, re: RegExp, hint: string): string | undefined => {
    const v = str(ctx, key);
    if (v !== undefined && !re.test(v)) problems.push(`${key}（${hint}）`);
    return v;
  };
  const githubRepositoryId = optionalMatching(
    'githubRepositoryId',
    /^\d{1,20}$/,
    'リポジトリの数値 ID',
  );
  const wfHint = '組織/リポジトリ/.github/workflows/ファイル名.yml@refs/heads/ブランチ';
  const githubReleaseWorkflowRef = optionalMatching(
    'githubReleaseWorkflowRef',
    WORKFLOW_REF_RE,
    wfHint,
  );
  const githubInfraWorkflowRef = optionalMatching(
    'githubInfraWorkflowRef',
    WORKFLOW_REF_RE,
    wfHint,
  );
  const dbResourceId = optionalMatching(
    'dbResourceId',
    DB_RESOURCE_ID_RE,
    'db- ＋ 26桁の英大文字・数字',
  );

  const natGateways = int(ctx, 'natGateways', 1, problems);
  if (![1, 2].includes(natGateways)) problems.push('natGateways（1 か 2）');
  const desiredCount = int(ctx, 'desiredCount', isProd ? 2 : 1, problems, 0, 4);

  const interfaceEndpoints = bool(ctx, 'interfaceEndpoints', false, problems);
  const dnsFirewall = bool(ctx, 'dnsFirewall', false, problems);
  const wafEnabled = bool(ctx, 'wafEnabled', false, problems);
  const dbMultiAz = bool(ctx, 'dbMultiAz', isProd, problems);
  const createOidcProvider = bool(ctx, 'createOidcProvider', true, problems);
  const createGuardDutyDetector = bool(ctx, 'createGuardDutyDetector', true, problems);
  const crossRegionBackup = bool(ctx, 'crossRegionBackup', isProd, problems);
  const vaultLock = bool(ctx, 'vaultLock', isProd, problems);
  const deletionProtection = bool(ctx, 'deletionProtection', isProd, problems);
  // Fargate の組み合わせの検査は AWS に任せ、ここでは桁の間違い（NaN・負数・極端な値）を止める
  const cpu = int(ctx, 'cpu', 512, problems, 256, 4096);
  const memoryMiB = int(ctx, 'memoryMiB', 1024, problems, 512, 30720);
  const bakeTimeMinutes = int(ctx, 'bakeTimeMinutes', 15, problems, 0, 1440);
  const totpEncryptionKeyId = int(ctx, 'totpEncryptionKeyId', 1, problems, 1, 255);
  const canaryIntervalMinutes = int(ctx, 'canaryIntervalMinutes', isProd ? 2 : 5, problems, 1, 60);

  if (problems.length > 0) throw new ConfigError(problems);

  const prefix = `koutei-${envName}`;
  return {
    envName,
    isProd,
    prefix,
    account,
    region,
    backupRegion: BACKUP_REGION,
    bootstrapQualifier: str(ctx, 'bootstrapQualifier') ?? 'hnb659fds',
    ssoRegion: str(ctx, 'ssoRegion') ?? PRIMARY_REGION,
    vpcCidr: str(ctx, 'vpcCidr') ?? (isProd ? '10.20.0.0/16' : '10.10.0.0/16'),
    natGateways,
    interfaceEndpoints,
    dnsFirewall,
    wafEnabled,
    dbInstanceClass: str(ctx, 'dbInstanceClass') ?? (isProd ? 't4g.medium' : 't4g.small'),
    dbMultiAz,
    dbAllocatedStorageGiB: 20,
    dbMaxAllocatedStorageGiB: 100,
    dbBackupRetentionDays: 14,
    desiredCount,
    cpu,
    memoryMiB,
    bakeTimeMinutes,
    domainName,
    certificateArn,
    hostedZoneId: str(ctx, 'hostedZoneId'),
    hostedZoneName: str(ctx, 'hostedZoneName'),
    testListenerExtraCidrs,
    appImageDigest,
    jobsImageDigest,
    appBuildId,
    jobsBuildId,
    githubRepo,
    githubReleaseEnvironment: isProd ? 'production' : 'stg',
    githubInfraEnvironment: isProd ? 'production-infra' : 'stg',
    createOidcProvider,
    githubRepositoryId,
    githubReleaseWorkflowRef,
    githubInfraWorkflowRef,
    dbResourceId,
    opsEmails,
    adminEmails,
    createGuardDutyDetector,
    totpEncryptionKeyId,
    canaryIntervalMinutes,
    canaryExpectedText: str(ctx, 'canaryExpectedText') ?? 'ログイン',
    crossRegionBackup,
    vaultLock,
    restoreSourceCidrs,
    deletionProtection,
  };
}

export function buildOrgConfig(ctx: Ctx): OrgConfig {
  const problems: string[] = [];
  const allowPlaceholders = bool(ctx, 'allowPlaceholders', false, problems);
  const required = (key: string, placeholder: string): string => {
    const v = str(ctx, key);
    if (v !== undefined) return v;
    if (allowPlaceholders) return placeholder;
    problems.push(`${key}（必須）`);
    return placeholder;
  };
  const managementAccount = required('managementAccount', PLACEHOLDER.accounts.management);
  const logArchiveAccount = required('logArchiveAccount', PLACEHOLDER.accounts.logArchive);
  const stgAccount = required('stgAccount', PLACEHOLDER.accounts.stg);
  const prodAccount = required('prodAccount', PLACEHOLDER.accounts.prod);
  for (const [k, v] of Object.entries({
    managementAccount,
    logArchiveAccount,
    stgAccount,
    prodAccount,
  })) {
    if (!ACCOUNT_RE.test(v)) problems.push(`${k}（12桁の数字）`);
  }
  const ssoInstanceArn = required('ssoInstanceArn', PLACEHOLDER.ssoInstanceArn);
  const scpTargetIds = list(ctx, 'scpTargetIds');
  if (scpTargetIds.length === 0) {
    if (allowPlaceholders) scpTargetIds.push(PLACEHOLDER.ouId);
    else problems.push('scpTargetIds（SCP を付ける OU の ID。カンマ区切り）');
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return {
    managementAccount,
    logArchiveAccount,
    stgAccount,
    prodAccount,
    region: PRIMARY_REGION,
    ssoRegion: str(ctx, 'ssoRegion') ?? PRIMARY_REGION,
    ssoInstanceArn,
    scpTargetIds,
    trailBucketName: `koutei-org-trail-${logArchiveAccount}`,
  };
}

/** Identity Center の許可セットのロール（名前の末尾に乱数が付くため前方一致で指定する。ADR-010 4.）。 */
export function ssoRoleArnPattern(
  account: string,
  ssoRegion: string,
  permissionSet: string,
): string {
  return `arn:aws:iam::${account}:role/aws-reserved/sso.amazonaws.com/${ssoRegion}/AWSReservedSSO_${permissionSet}_*`;
}

/** 名前を固定するロール・資源（バケットポリシー・鍵ポリシーから ARN で参照するため）。 */
export function names(
  cfg: Pick<EnvConfig, 'prefix' | 'account' | 'region' | 'backupRegion' | 'bootstrapQualifier'>,
) {
  const p = cfg.prefix;
  return {
    families: {
      app: `${p}-app`,
      migrate: `${p}-migrate`,
      smoke: `${p}-smoke`,
      ops: `${p}-ops`,
      backup: `${p}-backup`,
      purge: `${p}-purge`,
      /** 復元の作業用（復元用ロールをタスクロールにして VPC の中から論理バックアップを取得する。RV6-009） */
      restore: `${p}-restore-task`,
    },
    migrateStateMachineName: `${p}-migrate-run`,
    smokeStateMachineName: `${p}-smoke-run`,
    roleName: (n: string) => `${p}-${n}`,
    roleArn: (n: string) => `arn:aws:iam::${cfg.account}:role/${p}-${n}`,
    restoreRoleName: `${p}-restore`,
    restoreRoleArn: `arn:aws:iam::${cfg.account}:role/${p}-restore`,
    awsBackupRoleName: `${p}-aws-backup`,
    awsBackupRoleArn: `arn:aws:iam::${cfg.account}:role/${p}-aws-backup`,
    albLogBucket: `${p}-alb-logs-${cfg.account}`,
    logicalBackupBucket: `${p}-logical-backup-${cfg.account}`,
    osakaVaultName: `${p}-vault-osaka`,
    osakaVaultArn: `arn:aws:backup:${cfg.backupRegion}:${cfg.account}:backup-vault:${p}-vault-osaka`,
    tokyoVaultName: `${p}-vault`,
    dbIdentifier: `${p}-db`,
    clusterName: `${p}-cluster`,
    serviceName: `${p}-app`,
    appLogGroup: `/${p}/app`,
    auditLogGroup: `/${p}/audit`,
    execLogGroup: `/${p}/ecs-exec`,
    jobsLogGroup: `/${p}/jobs`,
    rdsPostgresLogGroup: `/aws/rds/instance/${p}-db/postgresql`,
    rdsUpgradeLogGroup: `/aws/rds/instance/${p}-db/upgrade`,
    alarmHistoryLogGroup: `/${p}/alarm-state-history`,
    cfnExecRoleName: `cdk-${cfg.bootstrapQualifier}-cfn-exec-role-${cfg.account}-${cfg.region}`,
    cfnExecRoleArn: `arn:aws:iam::${cfg.account}:role/cdk-${cfg.bootstrapQualifier}-cfn-exec-role-${cfg.account}-${cfg.region}`,
    /** 作成するロールに付ける権限の境界（BootstrapPrereqStack）。 */
    boundaryPolicyArn: `arn:aws:iam::${cfg.account}:policy/${p}-permissions-boundary`,
    cfnExecPolicyArn: `arn:aws:iam::${cfg.account}:policy/${p}-cfn-exec`,
  };
}

export type Names = ReturnType<typeof names>;
