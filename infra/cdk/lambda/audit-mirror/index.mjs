// 監査ログの写し（SEC-012・ADR-007）：アプリが標準出力に出した `audit` 付きの行を、別のロググループ
// （専用の KMS 鍵・1年。復号は ProdAudit だけ）へ写す。CloudWatch Logs の購読フィルターから呼ばれる。
// アプリのロールには書き込みの権限を持たせない（このロールだけが書き込む）。
//
// 写すのは「構造化ログの行のうち audit を持つもの」だけ。通知の本文には使わない（SEC-027）。
// 判定・変換は純粋な関数（transform）にして、単体試験できるようにしてある。AWS SDK は handler の中で読み込む。

import { gunzipSync } from 'node:zlib';

const MAX_BATCH = 500;

/**
 * @param {{ logEvents?: Array<{ id?: string, timestamp: number, message: string }> }} payload 購読フィルターが渡す、展開後の内容
 * @returns {Array<{ timestamp: number, message: string }>} 写す行（時刻の昇順）
 */
export function transform(payload) {
  const out = [];
  for (const e of payload?.logEvents ?? []) {
    let parsed;
    try {
      parsed = JSON.parse(e.message);
    } catch {
      continue; // 構造化ログでない行は写さない
    }
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      parsed.audit !== undefined &&
      parsed.audit !== null
    ) {
      out.push({ timestamp: e.timestamp, message: e.message });
    }
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

/** 1日1本のログストリーム名（UTC の日付）。 */
export function streamNameFor(timestampMs) {
  return `audit-${new Date(timestampMs).toISOString().slice(0, 10)}`;
}

export async function handler(event) {
  const group = process.env.AUDIT_LOG_GROUP ?? '';
  const payload = JSON.parse(
    gunzipSync(Buffer.from(event.awslogs.data, 'base64')).toString('utf8'),
  );
  if (payload.messageType !== 'DATA_MESSAGE') return { copied: 0 };
  const events = transform(payload);
  if (events.length === 0) return { copied: 0 };

  const { CloudWatchLogsClient, CreateLogStreamCommand, PutLogEventsCommand } =
    await import('@aws-sdk/client-cloudwatch-logs');
  const client = new CloudWatchLogsClient({});
  // 日をまたぐ場合に備え、ストリームごとにまとめる
  const byStream = new Map();
  for (const e of events) {
    const name = streamNameFor(e.timestamp);
    byStream.set(name, [...(byStream.get(name) ?? []), e]);
  }
  for (const [stream, list] of byStream) {
    try {
      await client.send(new CreateLogStreamCommand({ logGroupName: group, logStreamName: stream }));
    } catch (err) {
      if (err?.name !== 'ResourceAlreadyExistsException') throw err;
    }
    for (let i = 0; i < list.length; i += MAX_BATCH) {
      await client.send(
        new PutLogEventsCommand({
          logGroupName: group,
          logStreamName: stream,
          logEvents: list.slice(i, i + MAX_BATCH),
        }),
      );
    }
  }
  return { copied: events.length };
}
