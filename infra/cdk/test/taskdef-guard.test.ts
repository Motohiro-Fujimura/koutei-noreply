import { describe, expect, it } from 'vitest';
import { evaluate, message, type GuardContext } from '../lambda/taskdef-guard/index.mjs';

const MIGRATE_ARN = 'arn:aws:ecs:ap-northeast-1:222222222222:task-definition/koutei-prod-migrate:7';
const SMOKE_ARN = 'arn:aws:ecs:ap-northeast-1:222222222222:task-definition/koutei-prod-smoke:3';
const ctx: GuardContext = {
  guardedFamilies: ['koutei-prod-migrate', 'koutei-prod-smoke', 'koutei-prod-restore-task'],
  cfnExecRoleName: 'cdk-hnb659fds-cfn-exec-role-222222222222-ap-northeast-1',
  allowedTaskDefinitionArns: new Set([MIGRATE_ARN, SMOKE_ARN]),
  stateMachineRoleNames: ['koutei-prod-migrate-sfn', 'koutei-prod-smoke-sfn'],
  restoreFamily: 'koutei-prod-restore-task',
  restoreRoleName: 'koutei-prod-restore',
};
const RESTORE_ARN =
  'arn:aws:ecs:ap-northeast-1:222222222222:task-definition/koutei-prod-restore-task:2';

const register = (
  family: string,
  issuer: string,
  arn = `arn:aws:ecs:ap-northeast-1:222222222222:task-definition/${family}:8`,
) => ({
  detail: {
    eventName: 'RegisterTaskDefinition',
    userIdentity: {
      arn: `arn:aws:sts::222222222222:assumed-role/${issuer}/x`,
      sessionContext: { sessionIssuer: { userName: issuer } },
    },
    requestParameters: { family },
    responseElements: { taskDefinition: { taskDefinitionArn: arn } },
  },
});

const runTask = (
  taskDefinition: string,
  overrides: unknown,
  usedArn: string,
  taskArn = 'arn:aws:ecs:ap-northeast-1:222222222222:task/koutei-prod-cluster/abc',
  caller = 'koutei-prod-migrate-sfn',
) => ({
  detail: {
    eventName: 'RunTask',
    userIdentity: {
      arn: `arn:aws:sts::222222222222:assumed-role/${caller}/run`,
      sessionContext: { sessionIssuer: { userName: caller } },
    },
    requestParameters: { taskDefinition, ...(overrides === undefined ? {} : { overrides }) },
    responseElements: { tasks: [{ taskArn, taskDefinitionArn: usedArn }] },
  },
});

describe('migrate・smoke のタスク定義の検知（SEC-037）', () => {
  it('CloudFormation の実行ロールによる登録は無視する（正規のデプロイ）', () => {
    const r = evaluate(register('koutei-prod-migrate', ctx.cfnExecRoleName), ctx);
    expect(r.action).toBe('ignore');
  });

  it('リリースのロールなど、他の主体による migrate の登録は、その版の登録解除と通知', () => {
    const r = evaluate(register('koutei-prod-migrate', 'gha-release-prod'), ctx);
    expect(r.action).toBe('deregister');
    expect(r.targets).toEqual([
      'arn:aws:ecs:ap-northeast-1:222222222222:task-definition/koutei-prod-migrate:8',
    ]);
    expect(r.reason).toContain('gha-release-prod');
  });

  it('対象外のファミリー（app）の登録は無視する（リリースのロールが app を登録するのは正規）', () => {
    expect(evaluate(register('koutei-prod-app', 'gha-release-prod'), ctx).action).toBe('ignore');
  });

  it('失敗した呼び出しは無視する', () => {
    const e = register('koutei-prod-migrate', 'gha-release-prod');
    (e.detail as Record<string, unknown>)['errorCode'] = 'AccessDenied';
    expect(evaluate(e, ctx).action).toBe('ignore');
  });

  it('command の上書きがある起動は、正規の版でも停止して通知（SEC-128）。上書きなしの起動は止めない（途中のマイグレーションを止めない）', () => {
    const withCommand = runTask(
      MIGRATE_ARN,
      { containerOverrides: [{ name: 'migrate', command: ['deploy'] }] },
      MIGRATE_ARN,
    );
    const r = evaluate(withCommand, ctx);
    expect(r.action).toBe('stop');
    expect(r.reason).toContain('containerOverrides.command');
    expect(evaluate(runTask('koutei-prod-migrate', undefined, MIGRATE_ARN), ctx).action).toBe(
      'ignore',
    );
    expect(evaluate(runTask(SMOKE_ARN, undefined, SMOKE_ARN), ctx).action).toBe('ignore');
  });

  it('環境変数・ロール・entryPoint の上書きがある起動は、タスクを停止して通知', () => {
    for (const overrides of [
      { containerOverrides: [{ name: 'migrate', environment: [{ name: 'X', value: 'y' }] }] },
      { containerOverrides: [{ name: 'migrate', command: ['deploy'], entryPoint: ['sh'] }] },
      { taskRoleArn: 'arn:aws:iam::222222222222:role/x' },
      { executionRoleArn: 'arn:aws:iam::222222222222:role/x' },
    ]) {
      const r = evaluate(runTask(MIGRATE_ARN, overrides, MIGRATE_ARN), ctx);
      expect(r.action, JSON.stringify(overrides)).toBe('stop');
      expect(r.targets).toHaveLength(1);
    }
  });

  it('CloudFormation が登録した版以外（リリースのロールが登録した migrate の版など）の起動は、停止して通知', () => {
    const other = 'arn:aws:ecs:ap-northeast-1:222222222222:task-definition/koutei-prod-migrate:9';
    const r = evaluate(runTask(other, undefined, other), ctx);
    expect(r.action).toBe('stop');
    expect(r.reason).toContain(other);
  });

  it('対象外のファミリー（app・ops・backup）の起動は無視する', () => {
    const app = 'arn:aws:ecs:ap-northeast-1:222222222222:task-definition/koutei-prod-app:3';
    expect(
      evaluate(runTask(app, { containerOverrides: [{ name: 'app', environment: [] }] }, app), ctx)
        .action,
    ).toBe('ignore');
  });

  it('呼び出し元が migrate・smoke のステートマシンのロール以外なら、正規の版でも停止して通知（ADR-010 追記案 F の 4.。リリースのロールの直接起動など）', () => {
    const arn = 'arn:aws:ecs:ap-northeast-1:222222222222:task/koutei-prod-cluster/abc';
    for (const caller of ['gha-release-prod', 'koutei-prod-smoke-sfn-other']) {
      const e = runTask(MIGRATE_ARN, undefined, MIGRATE_ARN, arn, caller);
      const r = evaluate(e, ctx);
      expect(r.action, caller).toBe('stop');
      expect(r.reason).toContain('以外');
      expect(r.targets).toEqual([arn]);
    }
    // smoke の起動は smoke のステートマシンからでも、許可した2つのロールのどちらでも止めない
    expect(
      evaluate(runTask(SMOKE_ARN, undefined, SMOKE_ARN, undefined, 'koutei-prod-smoke-sfn'), ctx)
        .action,
    ).toBe('ignore');
  });

  it('restore：呼び出せるのは復元用ロールだけ。復元用ロール・上書きなし・正規の版なら止めない（SEC-126）', () => {
    const arn = 'arn:aws:ecs:ap-northeast-1:222222222222:task/koutei-prod-cluster/r1';
    const c = new Set([...ctx.allowedTaskDefinitionArns, RESTORE_ARN]);
    const rctx = { ...ctx, allowedTaskDefinitionArns: c };
    expect(
      evaluate(runTask(RESTORE_ARN, undefined, RESTORE_ARN, arn, 'koutei-prod-restore'), rctx)
        .action,
    ).toBe('ignore');
    // 他のロール（migrate のステートマシンのロールを含む）からは停止
    for (const caller of ['gha-release-prod', 'koutei-prod-migrate-sfn']) {
      const r = evaluate(runTask(RESTORE_ARN, undefined, RESTORE_ARN, arn, caller), rctx);
      expect(r.action, caller).toBe('stop');
      expect(r.targets).toEqual([arn]);
    }
    // 復元用ロールでも、上書き・登録されていない版は停止
    const withEnv = runTask(
      RESTORE_ARN,
      { containerOverrides: [{ name: 'restore', environment: [{ name: 'X', value: 'y' }] }] },
      RESTORE_ARN,
      arn,
      'koutei-prod-restore',
    );
    expect(evaluate(withEnv, rctx).action).toBe('stop');
    const other =
      'arn:aws:ecs:ap-northeast-1:222222222222:task-definition/koutei-prod-restore-task:9';
    expect(
      evaluate(runTask(other, undefined, other, arn, 'koutei-prod-restore'), rctx).action,
    ).toBe('stop');
    // 復元用ロール以外による restore の版の登録は、登録解除
    const reg = evaluate(register('koutei-prod-restore-task', 'gha-release-prod'), rctx);
    expect(reg.action).toBe('deregister');
  });

  it('restore のネットワークの指定：公開 IP あり・restore 用以外のセキュリティグループの起動は停止（SEC-135）', () => {
    const arn = 'arn:aws:ecs:ap-northeast-1:222222222222:task/koutei-prod-cluster/r2';
    const c = new Set([...ctx.allowedTaskDefinitionArns, RESTORE_ARN]);
    const rctx = { ...ctx, allowedTaskDefinitionArns: c, restoreSecurityGroupId: 'sg-restore' };
    const withNet = (awsvpc: Record<string, unknown>) => {
      const e = runTask(RESTORE_ARN, undefined, RESTORE_ARN, arn, 'koutei-prod-restore');
      (e.detail.requestParameters as Record<string, unknown>)['networkConfiguration'] = {
        awsvpcConfiguration: awsvpc,
      };
      return e;
    };
    expect(
      evaluate(withNet({ assignPublicIp: 'DISABLED', securityGroups: ['sg-restore'] }), rctx)
        .action,
    ).toBe('ignore');
    for (const bad of [
      { assignPublicIp: 'ENABLED', securityGroups: ['sg-restore'] },
      { assignPublicIp: 'DISABLED', securityGroups: ['sg-other'] },
      { assignPublicIp: 'DISABLED', securityGroups: ['sg-restore', 'sg-other'] },
      { assignPublicIp: 'DISABLED' },
    ]) {
      expect(evaluate(withNet(bad), rctx).action, JSON.stringify(bad)).toBe('stop');
    }
  });

  it('通知の本文は定型の文と識別子だけ（秘密の値を含まない。SEC-027）', () => {
    const e = runTask(
      MIGRATE_ARN,
      {
        containerOverrides: [
          { name: 'migrate', environment: [{ name: 'SECRET', value: 'hunter2' }] },
        ],
      },
      MIGRATE_ARN,
    );
    const text = message(evaluate(e, ctx), e);
    expect(text).toContain('想定外');
    expect(text).not.toContain('hunter2');
  });
});
