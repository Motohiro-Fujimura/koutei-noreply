import { describe, expect, it } from 'vitest';
import {
  buildEnvConfig,
  buildOrgConfig,
  ConfigError,
  contextFromEnv,
  names,
  ssoRoleArnPattern,
} from '../lib/config.js';

const OK = { allowPlaceholders: 'true', buildId: 'build-1' };
const REAL = {
  account: '123456789012',
  appBuildId: '20261118-abc1234',
  jobsBuildId: '20261118-abc1234',
  appImageDigest: `sha256:${'a'.repeat(64)}`,
  jobsImageDigest: `sha256:${'a'.repeat(64)}`,
  domainName: 'koutei.example.org',
  certificateArn:
    'arn:aws:acm:ap-northeast-1:123456789012:certificate/11111111-2222-3333-4444-555555555555',
  githubRepo: 'org/repo',
  opsEmails: 'ops@example.org',
  adminEmails: 'admin@example.org',
  restoreSourceCidrs: '198.51.100.7/32',
};

describe('設定（config）', () => {
  it('仮の値は allowPlaceholders=true のときだけ使える（実際のデプロイでは実値が必須）', () => {
    expect(() => buildEnvConfig('prod', { buildId: 'b1' })).toThrow(ConfigError);
    try {
      buildEnvConfig('prod', { buildId: 'b1' });
    } catch (e) {
      const problems = (e as ConfigError).problems.join(' ');
      for (const key of [
        'account',
        'imageDigest',
        'domainName',
        'certificateArn',
        'opsEmails',
        'restoreSourceCidrs',
      ]) {
        expect(problems).toContain(key);
      }
    }
    expect(() => buildEnvConfig('prod', REAL)).not.toThrow();
  });

  it('BUILD_ID は必須（本番も stg も）。未設定・dev・不正な文字・65文字以上は失敗する', () => {
    const base = { allowPlaceholders: 'true' };
    expect(() => buildEnvConfig('prod', base)).toThrow(/buildId/);
    expect(() => buildEnvConfig('stg', base)).toThrow(/buildId/);
    expect(() => buildEnvConfig('prod', { ...base, buildId: 'dev' })).toThrow(/dev/);
    expect(() => buildEnvConfig('prod', { ...base, buildId: 'a b' })).toThrow(/buildId/);
    expect(() => buildEnvConfig('prod', { ...base, buildId: 'x'.repeat(65) })).toThrow(/buildId/);
    expect(buildEnvConfig('prod', { ...base, buildId: 'x'.repeat(64) }).appBuildId).toHaveLength(
      64,
    );
    // allowPlaceholders でも BUILD_ID の仮の値は作らない
    expect(() => buildEnvConfig('prod', { allowPlaceholders: 'true' })).toThrow(/BUILD_ID/);
  });

  it('環境変数 BUILD_ID でも渡せる（コンテキストが優先）', () => {
    const cfg = buildEnvConfig('stg', { allowPlaceholders: 'true' }, { BUILD_ID: 'from-env' });
    expect(cfg.appBuildId).toBe('from-env');
    expect(cfg.jobsBuildId).toBe('from-env');
    expect(contextFromEnv({ buildId: 'ctx' }, { BUILD_ID: 'env' })['buildId']).toBe('ctx');
  });

  it('イメージのダイジェストは sha256:＋64桁の16進数だけ（タグ・手書きの短い値は不可。SEC-038）', () => {
    expect(() => buildEnvConfig('stg', { ...OK, imageDigest: 'latest' })).toThrow(/imageDigest/);
    expect(() => buildEnvConfig('stg', { ...OK, imageDigest: 'sha256:abc' })).toThrow(
      /imageDigest/,
    );
    expect(() => buildEnvConfig('stg', { ...OK, imageDigest: `sha256:${'A'.repeat(64)}` })).toThrow(
      /imageDigest/,
    );
  });

  it('リージョンは東京だけ（NFR-025）、アカウントは12桁、全開放の CIDR は不可', () => {
    expect(() => buildEnvConfig('stg', { ...OK, region: 'us-east-1' })).toThrow(/region/);
    expect(() => buildEnvConfig('stg', { ...OK, account: '1234' })).toThrow(/account/);
    expect(() => buildEnvConfig('stg', { ...OK, testListenerExtraCidrs: '0.0.0.0/0' })).toThrow(
      /CIDR/,
    );
  });

  it('判断待ちの機能は既定でオフ（SEC-033 のエンドポイント・DNS Firewall、SEC-034 の WAF）', () => {
    const cfg = buildEnvConfig('prod', OK);
    expect(cfg.interfaceEndpoints).toBe(false);
    expect(cfg.dnsFirewall).toBe(false);
    expect(cfg.wafEnabled).toBe(false);
  });

  it('prod と stg の既定値は基本設計 7章のとおり', () => {
    const prod = buildEnvConfig('prod', OK);
    const stg = buildEnvConfig('stg', OK);
    expect([prod.desiredCount, prod.dbMultiAz, prod.dbInstanceClass]).toEqual([
      2,
      true,
      't4g.medium',
    ]);
    expect([stg.desiredCount, stg.dbMultiAz, stg.dbInstanceClass]).toEqual([1, false, 't4g.small']);
    expect(prod.natGateways).toBe(1);
    expect(prod.deletionProtection).toBe(true);
    expect(stg.deletionProtection).toBe(false);
    expect(prod.githubReleaseEnvironment).toBe('production');
    expect(prod.githubInfraEnvironment).toBe('production-infra');
    expect(stg.githubReleaseEnvironment).toBe('stg');
  });

  it('組織の設定も、実値が必須（仮の値は allowPlaceholders のときだけ）', () => {
    expect(() => buildOrgConfig({})).toThrow(ConfigError);
    expect(buildOrgConfig({ allowPlaceholders: 'true' }).scpTargetIds).toHaveLength(1);
  });

  it('許可セットのロールは前方一致で指定する（名前の末尾に乱数が付くため）', () => {
    expect(ssoRoleArnPattern('123456789012', 'ap-northeast-1', 'ProdOps')).toBe(
      'arn:aws:iam::123456789012:role/aws-reserved/sso.amazonaws.com/ap-northeast-1/AWSReservedSSO_ProdOps_*',
    );
  });

  it('資源の名前は環境ごとに分かれる', () => {
    const a = names(buildEnvConfig('prod', OK));
    const b = names(buildEnvConfig('stg', OK));
    expect(a.families.migrate).toBe('koutei-prod-migrate');
    expect(b.families.migrate).toBe('koutei-stg-migrate');
    expect(a.logicalBackupBucket).not.toBe(b.logicalBackupBucket);
  });
});

describe('設定の検査（RV6-007）', () => {
  it('真偽値の誤記は黙って false にせず、問題として止める', () => {
    for (const bad of ['ture', 'yes', 'on', 'TRUE', 'flase']) {
      expect(() => buildEnvConfig('prod', { ...OK, vaultLock: bad }), bad).toThrow(/vaultLock/);
    }
    expect(() => buildEnvConfig('prod', { ...OK, wafEnabled: 'ture' })).toThrow(/wafEnabled/);
    expect(() => buildEnvConfig('prod', { ...OK, allowPlaceholders: 'ture' })).toThrow(
      /allowPlaceholders/,
    );
    expect(buildEnvConfig('prod', { ...OK, vaultLock: 'false' }).vaultLock).toBe(false);
    expect(buildEnvConfig('prod', { ...OK, vaultLock: '0' }).vaultLock).toBe(false);
    expect(buildEnvConfig('stg', { ...OK, vaultLock: '1' }).vaultLock).toBe(true);
    expect(buildEnvConfig('stg', { ...OK, vaultLock: true }).vaultLock).toBe(true);
    expect(() => buildOrgConfig({ allowPlaceholders: 'yes' })).toThrow(/allowPlaceholders/);
  });

  it('数値は整数・範囲を検査する（NaN・小数・範囲外は止める）', () => {
    for (const [key, bad] of [
      ['desiredCount', 'abc'],
      ['desiredCount', '1.5'],
      ['desiredCount', '-1'],
      ['natGateways', 'x'],
      ['cpu', 'x'],
      ['cpu', '0'],
      ['memoryMiB', '10'],
      ['bakeTimeMinutes', '-5'],
      ['bakeTimeMinutes', '99999'],
      ['canaryIntervalMinutes', '0'],
      ['totpEncryptionKeyId', '0'],
      ['totpEncryptionKeyId', '256'],
    ] as const) {
      expect(() => buildEnvConfig('prod', { ...OK, [key]: bad }), `${key}=${bad}`).toThrow(
        new RegExp(key),
      );
    }
    expect(buildEnvConfig('prod', { ...OK, bakeTimeMinutes: '30' }).bakeTimeMinutes).toBe(30);
    expect(buildEnvConfig('prod', OK).totpEncryptionKeyId).toBe(1);
  });

  it('CIDR は IPv4 の /32 だけ（各桁 0〜255）。復元用の取得元・テスト用リスナーの許可元（SEC-112）', () => {
    for (const bad of [
      '203.0.113.0/24',
      '203.0.113.10/31',
      '203.0.113.300/32',
      '999.1.1.1/32',
      '0.0.0.0/32',
      '10.0.0.1',
      '10.0.0.1/33',
      '::1/128',
      'abc',
    ]) {
      expect(() => buildEnvConfig('prod', { ...OK, restoreSourceCidrs: bad }), bad).toThrow(/CIDR/);
      expect(() => buildEnvConfig('stg', { ...OK, testListenerExtraCidrs: bad }), bad).toThrow(
        /CIDR/,
      );
    }
    const ok = buildEnvConfig('prod', {
      ...OK,
      restoreSourceCidrs: '198.51.100.7/32,198.51.100.8/32',
      testListenerExtraCidrs: '203.0.113.9/32',
    });
    expect(ok.restoreSourceCidrs).toHaveLength(2);
    expect(ok.testListenerExtraCidrs).toEqual(['203.0.113.9/32']);
  });

  it('SEC-124：repository_id・workflow ref・DbiResourceId の形を検査する', () => {
    expect(() => buildEnvConfig('prod', { ...OK, githubRepositoryId: 'abc' })).toThrow(
      /githubRepositoryId/,
    );
    expect(() => buildEnvConfig('prod', { ...OK, dbResourceId: 'db-123' })).toThrow(/dbResourceId/);
    expect(() =>
      buildEnvConfig('prod', {
        ...OK,
        githubInfraWorkflowRef: 'o/r/.github/workflows/x.yml@refs/tags/v1',
      }),
    ).toThrow(/githubInfraWorkflowRef/);
    const cfg = buildEnvConfig('prod', {
      ...OK,
      githubRepositoryId: '42',
      dbResourceId: 'db-ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    });
    expect(cfg.githubRepositoryId).toBe('42');
    expect(cfg.dbResourceId).toBe('db-ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  });

  it('環境変数 GITHUB_REPOSITORY_ID・APP_IMAGE_DIGEST・JOBS_BUILD_ID でも渡せる', () => {
    const cfg = buildEnvConfig(
      'stg',
      { allowPlaceholders: 'true' },
      {
        APP_BUILD_ID: 'a1',
        JOBS_BUILD_ID: 'j1',
        APP_IMAGE_DIGEST: `sha256:${'1'.repeat(64)}`,
        JOBS_IMAGE_DIGEST: `sha256:${'2'.repeat(64)}`,
        GITHUB_REPOSITORY_ID: '7',
      },
    );
    expect([cfg.appBuildId, cfg.jobsBuildId]).toEqual(['a1', 'j1']);
    expect(cfg.appImageDigest).toBe(`sha256:${'1'.repeat(64)}`);
    expect(cfg.jobsImageDigest).toBe(`sha256:${'2'.repeat(64)}`);
    expect(cfg.githubRepositoryId).toBe('7');
  });
});

describe('実際のデプロイでは4つの値を別々に渡す（RV6-019）', () => {
  it('共通の buildId・imageDigest は、allowPlaceholders でないときは使えない（黙って補わない）', () => {
    expect(() => buildEnvConfig('prod', { ...REAL, buildId: 'common-1' })).toThrow(/buildId/);
    expect(() =>
      buildEnvConfig('stg', { ...REAL, imageDigest: `sha256:${'b'.repeat(64)}` }),
    ).toThrow(/imageDigest/);
    // 片方だけ共通の値で補う混在も止める
    const { jobsBuildId: _j, ...onlyApp } = REAL;
    expect(() => buildEnvConfig('prod', { ...onlyApp, buildId: 'common-1' })).toThrow(/buildId/);
    expect(() => buildEnvConfig('prod', onlyApp)).toThrow(/jobsBuildId/);
    const { jobsImageDigest: _d, ...noJobsDigest } = REAL;
    expect(() => buildEnvConfig('prod', noJobsDigest)).toThrow(/jobsImageDigest/);
    expect(() => buildEnvConfig('prod', REAL)).not.toThrow();
  });
});
