import { describe, expect, it } from 'vitest';
import { evaluate, message } from '../lambda/restore-watchdog/index.mjs';

const opts = { warnMinutes: 180, maxMinutes: 240, warnWindowMinutes: 10 };
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const task = (arn: string, ageMinutes: number) => ({
  taskArn: `arn:aws:ecs:ap-northeast-1:222222222222:task/koutei-prod-cluster/${arn}`,
  startedAtMs: NOW - ageMinutes * 60000,
});

describe('restore の稼働の監視（タスクの外から。SEC-125・132）', () => {
  it('3時間未満は何もしない。3時間を超えた最初の10分だけ通知（繰り返さない）。4時間以上は停止', () => {
    const r = evaluate(
      [
        task('young', 60),
        task('warn', 185),
        task('warned-before', 200),
        task('limit', 240),
        task('over', 400),
      ],
      NOW,
      opts,
    );
    expect(r.warn.map((a) => a.split('/').pop())).toEqual(['warn']);
    expect(r.stop.map((a) => a.split('/').pop())).toEqual(['limit', 'over']);
  });

  it('タスクがなければ何もしない', () => {
    expect(evaluate([], NOW, opts)).toEqual({ warn: [], stop: [] });
  });

  it('通知の本文は定型の文とタスク ID だけ', () => {
    const arn = task('abc123', 1).taskArn;
    for (const kind of ['warn', 'stop'] as const) {
      const text = message(kind, arn);
      expect(text).toContain('abc123');
      expect(text).toContain('restore');
      expect(text).not.toContain('arn:aws');
    }
  });
});
