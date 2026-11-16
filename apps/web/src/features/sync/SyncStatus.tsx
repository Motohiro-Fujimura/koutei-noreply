import { Button } from '@mantine/core';
import { useIsPhone } from '../../hooks/useIsPhone';
import { messages } from '../../messages';
import { requestPollNow, useSyncStatus } from './syncStore';

const m = messages.sync;

const TIME = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** `10:32:15`（日本時間。表示用の時刻。業務の判定には使わない） */
export function formatClock(ms: number): string {
  const p = Object.fromEntries(TIME.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const hour = p['hour'] === '24' ? '00' : p['hour'];
  return `${hour}:${p['minute']}:${p['second']}`;
}

/**
 * コンテキストバー右の「●最新 10:32:15」（設計 5.3）。点だけに頼らず時刻の文字を付ける。
 * 取得中は「更新中…」（回転記号は使わず、動きを減らす設定でも同じ文字）。スマートフォンは時刻のみ。
 */
export function SyncIndicator() {
  const s = useSyncStatus();
  const phone = useIsPhone();
  if (!s.active || s.lastOkAt === null) return null;
  const time = formatClock(s.lastOkAt);
  const failing = s.failures > 0;
  return (
    <span className="sync-indicator" data-failing={failing || undefined}>
      {s.phase === 'fetching' ? (
        <span>{s.resuming ? m.resuming : m.fetching}</span>
      ) : (
        <>
          <span className="sync-dot" aria-hidden="true" data-failing={failing || undefined}>
            ●
          </span>
          <span>{phone ? m.latestShort(time) : m.latest(time)}</span>
        </>
      )}
    </span>
  );
}

/**
 * ヘッダー直下の黄色の帯（設計 5.3）：失敗が2回続いたとき。復帰したら帯を消し、「最新の状態に戻りました」を
 * 短く読み上げる。画面の新しい版があるときの再読み込みの案内もここに出す。
 */
export function SyncBands() {
  const s = useSyncStatus();
  const failing = s.active && s.failures >= 2;
  return (
    <>
      {failing ? (
        <div className="sync-band" role="status">
          <span aria-hidden="true">⚠ </span>
          {m.failedBand(s.lastOkAt === null ? null : formatClock(s.lastOkAt))}{' '}
          <Button size="compact-sm" variant="default" onClick={requestPollNow}>
            {m.retryNow}
          </Button>
        </div>
      ) : null}
      {s.newBuild ? (
        <div className="sync-band" role="status">
          {m.newBuild}{' '}
          <Button size="compact-sm" variant="default" onClick={() => window.location.reload()}>
            {m.reloadPage}
          </Button>
        </div>
      ) : null}
      {s.recovered ? (
        <div className="visually-hidden" role="status" aria-live="polite">
          {m.recovered}
        </div>
      ) : null}
    </>
  );
}
