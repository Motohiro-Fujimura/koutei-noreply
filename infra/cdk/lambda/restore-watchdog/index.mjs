// restore（復元の作業の入れ物）の稼働の監視（SEC-125・132）。タスクの外から、上限と警報を効かせる。
//
// restore のタスクは、タスクの中の entrypoint が 4時間で終了し、3時間で警告の行を出すが、これはタスクの中の処理に頼る
// （Exec から kill -STOP などで止められる）。この Lambda は 5分ごとに ECS の状態から稼働時間を調べ、
// - 3時間を超えた（最初の10分の間だけ）：運用・管理者へ通知
// - 4時間を超えた：StopTask して通知
// entrypoint の上限は二重の防御として残す。判定は純粋な関数（evaluate）で、単体試験できる。
// 通知の本文は定型の文とタスクの識別子だけ（SEC-027）。

/**
 * @param {Array<{ taskArn: string, startedAtMs: number }>} tasks
 * @param {number} nowMs
 * @param {{ warnMinutes: number, maxMinutes: number, warnWindowMinutes: number }} opts
 * @returns {{ warn: string[], stop: string[] }}
 */
export function evaluate(tasks, nowMs, opts) {
  const warn = [];
  const stop = [];
  for (const t of tasks) {
    const minutes = (nowMs - t.startedAtMs) / 60000;
    if (minutes >= opts.maxMinutes) stop.push(t.taskArn);
    else if (minutes >= opts.warnMinutes && minutes < opts.warnMinutes + opts.warnWindowMinutes) {
      warn.push(t.taskArn);
    }
  }
  return { warn, stop };
}

export function message(kind, taskArn) {
  const id = String(taskArn).split('/').pop();
  return kind === 'stop'
    ? `【要確認】復元の作業の入れ物（restore）が4時間を超えたため、停止しました（タスク ${id}）。復元の作業の記録と照合してください。`
    : `復元の作業の入れ物（restore）が3時間を超えて動いています（タスク ${id}）。作業が終わっていれば StopTask で停止してください（4時間で自動停止します）。`;
}

export async function handler() {
  const cluster = process.env.CLUSTER_NAME ?? '';
  const family = process.env.FAMILY ?? '';
  const topicArns = JSON.parse(process.env.TOPIC_ARNS ?? '[]');
  const opts = {
    warnMinutes: Number(process.env.WARN_MINUTES ?? '180'),
    maxMinutes: Number(process.env.MAX_MINUTES ?? '240'),
    warnWindowMinutes: 10,
  };
  const { ECSClient, ListTasksCommand, DescribeTasksCommand, StopTaskCommand } =
    await import('@aws-sdk/client-ecs');
  const { SNSClient, PublishCommand } = await import('@aws-sdk/client-sns');
  const ecs = new ECSClient({});

  const arns = [];
  let nextToken;
  do {
    const res = await ecs.send(new ListTasksCommand({ cluster, family, nextToken }));
    arns.push(...(res.taskArns ?? []));
    nextToken = res.nextToken;
  } while (nextToken);

  const tasks = [];
  for (let i = 0; i < arns.length; i += 100) {
    const res = await ecs.send(
      new DescribeTasksCommand({ cluster, tasks: arns.slice(i, i + 100) }),
    );
    for (const t of res.tasks ?? []) {
      const at = t.startedAt ?? t.createdAt;
      if (t.taskArn && at) tasks.push({ taskArn: t.taskArn, startedAtMs: new Date(at).getTime() });
    }
  }

  const result = evaluate(tasks, Date.now(), opts);
  const sns = new SNSClient({});
  const notify = async (subject, text) => {
    for (const TopicArn of topicArns) {
      await sns.send(new PublishCommand({ TopicArn, Subject: subject, Message: text }));
    }
  };
  for (const taskArn of result.stop) {
    await ecs.send(
      new StopTaskCommand({ cluster, task: taskArn, reason: 'restore-watchdog：4時間の上限' }),
    );
    await notify('restore の自動停止', message('stop', taskArn));
  }
  for (const taskArn of result.warn) {
    await notify('restore の長時間の稼働', message('warn', taskArn));
  }
  return result;
}
