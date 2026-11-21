// migrate・smoke のタスク定義の「想定外の登録」と「想定外の RunTask」の検知（ADR-010 3. 2.、SEC-030・037）。
//
// 重要：これは **防止ではなく事後の封じ込め**である。CloudTrail から EventBridge に届くまで数分かかることがあり、
// その間は実行されうる。防止の主な統制は、タスク定義を CDK（CloudFormation の実行ロール）だけが登録できる構成と、
// GitHub の environment の保護（承認者・main だけ）である。
//
// - RegisterTaskDefinition：対象のファミリーで、CloudFormation の実行ロール以外からの登録 → その版を登録解除し、通知する。
// - RunTask：対象のファミリーで、(a) overrides に command 以外の上書きがある、(b) CloudFormation が
//   登録した版（スタックの資源の版）以外、または (c) 呼び出し元が migrate・smoke のステートマシンのロール以外
//   （ADR-010 追記案 F の 4.。リリースのロールなどが直接起動した）→ 起動したタスクを停止し、通知する。
//   正規の版・上書きなしのステートマシンからの起動は止めない。
//
// 判定は純粋な関数（evaluate）にして、単体試験できるようにしてある。AWS SDK は handler の中で読み込む。

/**
 * @param {any} event EventBridge の CloudTrail イベント（detail-type: AWS API Call via CloudTrail）
 * @param {{ guardedFamilies: string[], cfnExecRoleName: string, allowedTaskDefinitionArns: Set<string>, stateMachineRoleNames: string[] }} ctx
 * @returns {{ action: 'ignore' | 'deregister' | 'stop', reason: string, targets: string[] }}
 */
export function evaluate(event, ctx) {
  const d = event?.detail ?? {};
  const eventName = d.eventName;
  const ignore = (reason) => ({ action: 'ignore', reason, targets: [] });

  if (d.errorCode) return ignore('失敗した呼び出し（何も作られていない）');

  if (eventName === 'RegisterTaskDefinition') {
    const family = d.requestParameters?.family;
    if (!ctx.guardedFamilies.includes(family)) return ignore('対象外のファミリー');
    const issuer = d.userIdentity?.sessionContext?.sessionIssuer?.userName;
    if (issuer === ctx.cfnExecRoleName) return ignore('CloudFormation の実行ロールによる登録');
    const arn = d.responseElements?.taskDefinition?.taskDefinitionArn;
    return {
      action: 'deregister',
      reason: `${family} が CloudFormation の実行ロール以外（${issuer ?? '不明'}）から登録された`,
      targets: arn ? [arn] : [],
    };
  }

  if (eventName === 'RunTask') {
    const requested = String(d.requestParameters?.taskDefinition ?? '');
    const family = requested.split('/').pop()?.split(':')[0];
    if (!ctx.guardedFamilies.includes(family)) return ignore('対象外のファミリー');

    const problems = [];
    const overrides = d.requestParameters?.overrides ?? {};
    for (const key of Object.keys(overrides)) {
      if (key !== 'containerOverrides') problems.push(`overrides.${key} の上書き`);
    }
    for (const c of overrides.containerOverrides ?? []) {
      for (const key of Object.keys(c)) {
        // command も認めない（SEC-128：migrate・smoke・restore の command はタスク定義が固定する）
        if (key !== 'name') problems.push(`containerOverrides.${key} の上書き`);
      }
    }
    const caller = d.userIdentity?.sessionContext?.sessionIssuer?.userName;
    // restore は復元用ロールだけ、migrate・smoke はステートマシンのロールだけが起動できる（SEC-126・ADR-010 追記案 F の 4.）
    const allowedCallers =
      family === ctx.restoreFamily ? [ctx.restoreRoleName] : ctx.stateMachineRoleNames;
    if (!allowedCallers.includes(caller)) {
      problems.push(
        `呼び出し元（${caller ?? '不明'}）が、このファミリーの起動を許したロール（${allowedCallers.join('、')}）以外`,
      );
    }
    // restore のネットワークの指定（SEC-135）：公開 IP を付けない・restore 用のセキュリティグループだけ
    if (family === ctx.restoreFamily && ctx.restoreSecurityGroupId) {
      const vpc = d.requestParameters?.networkConfiguration?.awsvpcConfiguration ?? {};
      if (vpc.assignPublicIp === 'ENABLED')
        problems.push('公開 IP の割り当て（assignPublicIp=ENABLED）');
      const sgs = vpc.securityGroups ?? [];
      if (sgs.length !== 1 || sgs[0] !== ctx.restoreSecurityGroupId) {
        problems.push('セキュリティグループが restore 用の1つだけではない');
      }
    }
    const tasks = d.responseElements?.tasks ?? [];
    const usedArn = tasks[0]?.taskDefinitionArn ?? (requested.startsWith('arn:') ? requested : '');
    if (!usedArn || !ctx.allowedTaskDefinitionArns.has(usedArn)) {
      problems.push(
        `CloudFormation が登録した版（${[...ctx.allowedTaskDefinitionArns].join(', ') || 'なし'}）以外：${usedArn || '不明'}`,
      );
    }
    if (problems.length === 0) return ignore('想定どおりの起動');
    return {
      action: 'stop',
      reason: `${family} の起動が想定外：${problems.join('、')}`,
      targets: tasks.map((t) => t.taskArn).filter(Boolean),
    };
  }

  return ignore('対象外のイベント');
}

/** 通知の本文：定型の文と、版・タスクの識別子だけ（秘密の値・利用者の入力値を入れない。SEC-027）。 */
export function message(result, event) {
  const d = event?.detail ?? {};
  return [
    '【要確認】migrate・smoke・restore のタスクに想定外の操作を検知しました。',
    `操作：${d.eventName ?? '不明'}`,
    `内容：${result.reason}`,
    `対応：${result.action === 'deregister' ? '登録した版を登録解除しました' : '起動したタスクを停止しました'}`,
    `実行者：${d.userIdentity?.arn ?? '不明'}`,
    '運用手順書の「想定外のタスク定義の検知」に従って確認してください。',
  ].join('\n');
}

export async function handler(event) {
  const guardedFamilies = JSON.parse(process.env.GUARDED_FAMILIES ?? '[]');
  const cfnExecRoleName = process.env.CFN_EXEC_ROLE_NAME ?? '';
  const stackName = process.env.APP_STACK_NAME ?? '';
  const cluster = process.env.CLUSTER_NAME ?? '';
  const stateMachineRoleNames = JSON.parse(process.env.STATE_MACHINE_ROLE_NAMES ?? '[]');
  const restoreFamily = process.env.RESTORE_FAMILY ?? '';
  const restoreRoleName = process.env.RESTORE_ROLE_NAME ?? '';
  const restoreSecurityGroupId = process.env.RESTORE_SECURITY_GROUP_ID ?? '';
  const topicArn = process.env.TOPIC_ARN ?? '';

  const { CloudFormationClient, ListStackResourcesCommand } =
    await import('@aws-sdk/client-cloudformation');
  const { ECSClient, DeregisterTaskDefinitionCommand, StopTaskCommand } =
    await import('@aws-sdk/client-ecs');
  const { SNSClient, PublishCommand } = await import('@aws-sdk/client-sns');

  // 「CloudFormation が登録した版」：スタックの ECS::TaskDefinition の物理 ID（版の ARN）
  const allowed = new Set();
  const cfn = new CloudFormationClient({});
  // ページ送りする（DescribeStackResources は100件まで。SEC-128）
  let nextToken;
  do {
    const res = await cfn.send(
      new ListStackResourcesCommand({ StackName: stackName, NextToken: nextToken }),
    );
    for (const r of res.StackResourceSummaries ?? []) {
      if (r.ResourceType === 'AWS::ECS::TaskDefinition' && r.PhysicalResourceId)
        allowed.add(r.PhysicalResourceId);
    }
    nextToken = res.NextToken;
  } while (nextToken);

  const result = evaluate(event, {
    guardedFamilies,
    cfnExecRoleName,
    allowedTaskDefinitionArns: allowed,
    stateMachineRoleNames,
    restoreFamily,
    restoreRoleName,
    restoreSecurityGroupId,
  });
  if (result.action === 'ignore') return result;

  const ecs = new ECSClient({});
  if (result.action === 'deregister') {
    for (const arn of result.targets)
      await ecs.send(new DeregisterTaskDefinitionCommand({ taskDefinition: arn }));
  } else {
    for (const task of result.targets) {
      await ecs.send(new StopTaskCommand({ cluster, task, reason: 'taskdef-guard：想定外の起動' }));
    }
  }
  await new SNSClient({}).send(
    new PublishCommand({
      TopicArn: topicArn,
      Subject: '想定外のタスク定義の操作を検知',
      Message: message(result, event),
    }),
  );
  return result;
}
