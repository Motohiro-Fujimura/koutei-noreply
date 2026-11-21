import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createExportSlots, type ResponseLike } from './export-slots.js';

class FakeRaw extends EventEmitter implements ResponseLike {
  destroyed = false;
  writableFinished = false;
  destroy(): this {
    this.destroyed = true;
    this.emit('close');
    return this;
  }
  finish(): void {
    this.writableFinished = true;
    this.emit('close');
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createExportSlots（SEC-098・SEC-114）', () => {
  it('同じ利用者は同時 1 本。全体は maxConcurrent 本まで。超えたら 429 RATE_LIMITED', () => {
    const slots = createExportSlots({ maxConcurrent: () => 2 });
    slots.acquire('u1');
    expect(() => slots.acquire('u1')).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }));
    slots.acquire('u2');
    expect(() => slots.acquire('u3')).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }));
    expect(slots.size).toBe(2);
  });

  it('作成だけで返ったとき（release）に枠を空ける。何度呼んでもよい', () => {
    const slots = createExportSlots({ maxConcurrent: () => 1 });
    const slot = slots.acquire('u1');
    slot.release();
    slot.release();
    expect(slots.size).toBe(0);
    slots.acquire('u2'); // 空いた
  });

  it('送信の最中は枠を持ち続け、送信の完了（close）で空ける', () => {
    const slots = createExportSlots({ maxConcurrent: () => 1 });
    const raw = new FakeRaw();
    slots.acquire('u1').holdUntilSent(raw);
    expect(slots.size).toBe(1);
    expect(() => slots.acquire('u2')).toThrow(); // 送信中は新しい出力を始められない
    raw.finish();
    expect(slots.size).toBe(0);
    slots.acquire('u2');
  });

  it('接続が切れたとき（close）も空ける', () => {
    const slots = createExportSlots({ maxConcurrent: () => 1 });
    const raw = new FakeRaw();
    slots.acquire('u1').holdUntilSent(raw);
    raw.emit('close');
    expect(slots.size).toBe(0);
  });

  it('送信が時間の上限を超えたら、接続を切って空ける。上限の手前では切らない', () => {
    const slots = createExportSlots({ maxConcurrent: () => 1, sendTimeoutMs: 1_000 });
    const raw = new FakeRaw();
    slots.acquire('u1').holdUntilSent(raw);
    vi.advanceTimersByTime(999);
    expect(raw.destroyed).toBe(false);
    expect(slots.size).toBe(1);
    vi.advanceTimersByTime(1);
    expect(raw.destroyed).toBe(true);
    expect(slots.size).toBe(0);
  });

  it('送信が上限の前に終わったら、タイマーは止まる（あとで接続を切らない）', () => {
    const slots = createExportSlots({ maxConcurrent: () => 1, sendTimeoutMs: 1_000 });
    const raw = new FakeRaw();
    slots.acquire('u1').holdUntilSent(raw);
    raw.finish();
    vi.advanceTimersByTime(5_000);
    expect(raw.destroyed).toBe(false);
  });

  it('すでに送り終えている・切れている応答は、すぐ空ける', () => {
    const slots = createExportSlots({ maxConcurrent: () => 1 });
    const done = new FakeRaw();
    done.writableFinished = true;
    slots.acquire('u1').holdUntilSent(done);
    expect(slots.size).toBe(0);
    const gone = new FakeRaw();
    gone.destroyed = true;
    slots.acquire('u1').holdUntilSent(gone);
    expect(slots.size).toBe(0);
  });
});
