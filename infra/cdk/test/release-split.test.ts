import { beforeAll, describe, expect, it } from 'vitest';
import { buildEnv, iamPolicyStatements, statementsOfRole, type Built } from './helpers.js';

/**
 * リリースの2段（ADR-006 追記案「リリースの手順」）と、migrate・smoke の起動を Step Functions に任せる構成
 * （ADR-010 追記案 F。SEC-106・110、RV6-001・002）の試験。
 */

const digest = (c: string) => `sha256:${c.repeat(64)}`;
const A = digest('a');
const B = digest('b');
const C = digest('c');

type Json = Record<string, any>;

/** ファミリー名（接頭辞なし）ごとの、タスク定義のプロパティ。 */
function taskDefsByFamily(b: Built): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const r of Object.values(b.t.app.findResources('AWS::ECS::TaskDefinition'))) {
    const p = r['Properties'] as Json;
    out[String(p['Family']).replace(`${b.cfg.prefix}-`, '')] = p;
  }
  return out;
}

const JOB_FAMILIES = ['migrate', 'smoke', 'ops', 'backup', 'purge', 'restore-task'];

let prod: Built;
beforeAll(() => {
  prod = buildEnv('prod', {
    appImageDigest: A,
    jobsImageDigest: B,
    appBuildId: 'app-build-abcdef01234',
    jobsBuildId: 'jobs-build-abcdef01234',
  });
});

describe('app 用とジョブ用のダイジェスト・buildId の分割（RV6-001）', () => {
  it('app のタスク定義は appImageDigest・appBuildId、ジョブのタスク定義は jobsImageDigest（smoke の期待値は jobsBuildId）', () => {
    const defs = taskDefsByFamily(prod);
    const image = (f: string) => JSON.stringify(defs[f]?.['ContainerDefinitions'][0].Image);
    expect(image('app')).toContain(`@${A}`);
    for (const f of JOB_FAMILIES) expect(image(f), f).toContain(`@${B}`);
    const env = (f: string) =>
      Object.fromEntries(
        (defs[f]?.['ContainerDefinitions'][0].Environment ?? []).map((e: Json) => [
          e.Name,
          e.Value,
        ]),
      );
    expect(env('app')['BUILD_ID']).toBe('app-build-abcdef01234');
    expect(env('smoke')['BUILD_ID']).toBe('jobs-build-abcdef01234');
  });

  it('ジョブ用だけを変えても、app のタスク定義（とサービス）は変わらない（段1：migrate・smoke だけ新しい版）', () => {
    const next = buildEnv('prod', {
      appImageDigest: A,
      jobsImageDigest: C, // ジョブ用だけ新しい版
      appBuildId: 'app-build-abcdef01234',
      jobsBuildId: 'jobs-build-2-abcdef01234',
    });
    const before = taskDefsByFamily(prod);
    const after = taskDefsByFamily(next);
    expect(after['app']).toEqual(before['app']);
    for (const f of JOB_FAMILIES) expect(after[f], f).not.toEqual(before[f]);
    // サービスの定義（app のタスク定義への参照を含む）も同じ
    expect(next.t.app.findResources('AWS::ECS::Service')).toEqual(
      prod.t.app.findResources('AWS::ECS::Service'),
    );
  });

  it('app 用だけを変えても、ジョブのタスク定義は変わらない（段2：app だけ新しい版。migrate・smoke の版の ARN は動かない）', () => {
    const next = buildEnv('prod', {
      appImageDigest: C,
      jobsImageDigest: B,
      appBuildId: 'app-build-2-abcdef01234',
      jobsBuildId: 'jobs-build-abcdef01234',
    });
    const before = taskDefsByFamily(prod);
    const after = taskDefsByFamily(next);
    expect(after['app']).not.toEqual(before['app']);
    for (const f of JOB_FAMILIES) expect(after[f], f).toEqual(before[f]);
    // ステートマシンの定義（版の ARN を含む）も変わらない
    expect(next.t.app.findResources('AWS::StepFunctions::StateMachine')).toEqual(
      prod.t.app.findResources('AWS::StepFunctions::StateMachine'),
    );
  });

  it('共通の buildId・imageDigest だけを渡せば、app・ジョブの両方に使う（最初のデプロイ・synth 用）', () => {
    const b = buildEnv('stg', { buildId: 'one-abcdef01234', imageDigest: A });
    expect(b.cfg.appBuildId).toBe('one-abcdef01234');
    expect(b.cfg.jobsBuildId).toBe('one-abcdef01234');
    expect(b.cfg.appImageDigest).toBe(A);
    expect(b.cfg.jobsImageDigest).toBe(A);
  });

  it('それぞれの検査：不正なダイジェスト・dev の buildId は、どちらの側でも synth が失敗する', () => {
    expect(() => buildEnv('prod', { jobsImageDigest: 'latest' })).toThrow(/jobsImageDigest/);
    expect(() => buildEnv('prod', { appImageDigest: 'sha256:abc' })).toThrow(/appImageDigest/);
    expect(() => buildEnv('prod', { jobsBuildId: 'dev' })).toThrow(/jobsBuildId/);
    expect(() => buildEnv('prod', { appBuildId: 'a b' })).toThrow(/appBuildId/);
  });

  it('稼働中の版を次の cdk deploy へ引き継ぐための出力がある（機械的に渡す。手入力しない）', () => {
    const outs = Object.keys(prod.t.app.toJSON()['Outputs'] as Json);
    for (const o of ['AppImageDigest', 'JobsImageDigest', 'AppBuildId', 'JobsBuildId']) {
      expect(outs, o).toContain(o);
    }
  });
});

describe('migrate・smoke のステートマシン（SEC-106・110、RV6-002）', () => {
  const machines = () =>
    Object.entries(prod.t.app.findResources('AWS::StepFunctions::StateMachine')).map(([id, r]) => ({
      id,
      p: r['Properties'] as Json,
    }));

  it('migrate 用と smoke 用の2つ（標準ワークフロー・タイムアウトあり・ログ ALL）', () => {
    const ms = machines();
    expect(ms.map((m) => m.p['StateMachineName']).sort()).toEqual([
      'koutei-prod-migrate-run',
      'koutei-prod-smoke-run',
    ]);
    for (const m of ms) {
      expect(m.p['StateMachineType']).toBe('STANDARD');
      expect(m.p['LoggingConfiguration'].Level).toBe('ALL');
      expect(m.p['LoggingConfiguration'].IncludeExecutionData).toBe(false);
      expect(JSON.stringify(m.p['DefinitionString'])).toMatch(/TimeoutSeconds/);
    }
  });

  it('定義：ecs:runTask.sync の1つだけ。タスク定義は版の ARN（リビジョン付き）に固定。上書き・実行の入力の参照なし', () => {
    for (const m of machines()) {
      const family = String(m.p['StateMachineName']).includes('migrate') ? 'migrate' : 'smoke';
      const text = JSON.stringify(m.p['DefinitionString']);
      expect(text).toContain('states:::ecs:runTask.sync');
      // タスク定義の Ref はリビジョン付きの ARN。ファミリー名だけ（最新の版）にしない
      expect(text).toContain(`{"Ref":"${family}TaskDef`);
      expect(text).not.toContain(`\\"TaskDefinition\\":\\"koutei-prod-${family}\\"`);
      // 上書き・入力の参照を持たない
      expect(text).not.toMatch(/Overrides|ContainerOverrides/);
      expect(text).not.toMatch(/\.\$|\$\$|\$\./);
      expect(text).toContain('\\"InputPath\\":null');
      expect(text).toContain('\\"AssignPublicIp\\":\\"DISABLED\\"');
      expect(text).toContain('\\"EnableExecuteCommand\\":false');
      // 状態は1つ
      const states = text.match(/Type\\":\\"Task\\"/g) ?? [];
      expect(states).toHaveLength(1);
      expect(text.match(/\\"Type\\":/g)).toHaveLength(1);
    }
  });

  it('ステートマシンのロールだけが、その版の RunTask と、そのファミリーのロールの PassRole を持つ', () => {
    for (const family of ['migrate', 'smoke'] as const) {
      const stmts = statementsOfRole(prod.t.app, `${family}StateMachineRole`);
      const run = stmts.find((s) => s.Action.includes('ecs:RunTask'));
      const runRes = JSON.stringify(run?.Resource);
      // 版の ARN（Ref）。ファミリー全体（:*）ではない
      expect(runRes).toContain(`{"Ref":"${family}TaskDef`);
      expect(runRes).not.toContain('task-definition/');
      expect(run?.Condition).toHaveProperty('ArnEquals');
      const pass = stmts.find((s) => s.Action.includes('iam:PassRole'));
      const passRes = JSON.stringify(pass?.Resource);
      expect(passRes).toContain(`${family}ExecRole`);
      expect(passRes).toContain(`${family}TaskRole`);
      for (const other of [
        'app',
        'ops',
        'backup',
        'purge',
        family === 'migrate' ? 'smoke' : 'migrate',
      ]) {
        expect(passRes, other).not.toContain(`${other}ExecRole`);
        expect(passRes, other).not.toContain(`${other}TaskRole`);
      }
      expect(pass?.Condition).toEqual({
        StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' },
      });
      // ほかの権限は、タスクの確認・停止（このクラスターのタスクだけ）、.sync のルール、ログの配信だけ
      const actions = stmts.flatMap((s) => s.Action).sort();
      expect(actions).toEqual(
        expect.arrayContaining(['ecs:RunTask', 'iam:PassRole', 'events:PutRule']),
      );
      for (const a of actions) {
        expect(a).toMatch(/^(ecs:(RunTask|DescribeTasks|StopTask)|iam:PassRole|events:|logs:)/);
      }
      const rule = stmts.find((s) => s.Action.includes('events:PutRule'));
      expect(JSON.stringify(rule?.Resource)).toContain('rule/StepFunctionsGetEventsForECSTaskRule');
    }
  });

  it('migrate・smoke・ops・restore の PassRole を持つのは、そのステートマシンのロール（と ProdOps・復元用ロールの自分の分）だけ。リリースのロールには PassRole がない', () => {
    const all = [
      ...iamPolicyStatements(prod.t.app).map((s) => ({ ...s, stack: 'app' })),
      ...iamPolicyStatements(prod.t.access).map((s) => ({ ...s, stack: 'access' })),
    ].filter((s) => s.Effect === 'Allow' && s.Action.includes('iam:PassRole'));
    for (const s of all) {
      const res = JSON.stringify(s.Resource);
      const holder = s.roles.join(',');
      if (/(migrate|smoke)(Exec|Task)Role|koutei-prod-(migrate|smoke)-/.test(res)) {
        expect(holder, res).toMatch(/^(migrate|smoke)StateMachineRole/);
      }
      if (/opsExecRole|opsTaskRole|koutei-prod-ops-/.test(res)) {
        throw new Error('ops のロールの PassRole がこのスタックにある：' + holder);
      }
      expect(holder).not.toMatch(/^ReleaseRole/);
      expect(holder).not.toMatch(/^InfraRole/);
    }
  });

  it('ecs:RunTask を許可されているのは、Scheduler（backup・purge）・ステートマシン（migrate・smoke の版）・復元用ロール（restore）だけ', () => {
    const run = [
      ...iamPolicyStatements(prod.t.app),
      ...iamPolicyStatements(prod.t.access),
      ...iamPolicyStatements(prod.t.monitoring),
    ].filter((s) => s.Effect === 'Allow' && s.Action.includes('ecs:RunTask'));
    const holders = run.map((s) => s.roles.join(',')).sort();
    expect(holders.map((h) => h.replace(/[0-9A-F]{8}$/, ''))).toEqual(
      expect.arrayContaining(['migrateStateMachineRole', 'smokeStateMachineRole']),
    );
    for (const s of run) {
      expect(s.roles.join(','), JSON.stringify(s.Resource)).toMatch(
        /^(SchedulerRole|migrateStateMachineRole|smokeStateMachineRole|RestoreRole)/,
      );
    }
  });

  it('smoke・migrate のステートマシンの失敗（実行の失敗）をアラームで通知する', () => {
    for (const n of ['migrate-run-failed', 'smoke-run-failed']) {
      prod.t.monitoring.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: `koutei-prod-${n}`,
        MetricName: 'ExecutionsFailed',
        Namespace: 'AWS/States',
      });
    }
  });

  it('ステートマシンの変更（CloudFormation の実行ロール以外）を通知する（検知。F の 4.）', () => {
    const rules = Object.values(prod.t.monitoring.findResources('AWS::Events::Rule')).map((r) =>
      JSON.stringify((r['Properties'] as Json)['EventPattern']),
    );
    const rule = rules.find((r) => r.includes('UpdateStateMachine'));
    expect(rule).toBeDefined();
    expect(rule).toContain('anything-but');
    expect(rule).toContain('cdk-hnb659fds-cfn-exec-role-222222222222-ap-northeast-1');
  });
});
