import { describe, expect, it } from 'vitest';
import {
  createRateLimiter,
  createSensitiveGate,
  isAuthPath,
  RATE_LIMITS,
  SENSITIVE_LIMITS,
} from './rate-limit.js';

describe('接続元ごとの回数制限（API 2.1、SEC-004・005）', () => {
  it('上限までは通り、超えたら 429 RATE_LIMITED（Retry-After 付き）', () => {
    let now = 1_000_000;
    const limiter = createRateLimiter(() => now);
    for (let i = 0; i < 20; i++) limiter.hit('auth:1.2.3.4', 20);
    now += 10_000;
    try {
      limiter.hit('auth:1.2.3.4', 20);
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 50 });
    }
  });

  it('1分の窓が過ぎれば数え直す。接続元・種類ごとに別に数える', () => {
    let now = 0;
    const limiter = createRateLimiter(() => now);
    for (let i = 0; i < 3; i++) limiter.hit('locked:a', 3);
    expect(() => limiter.hit('locked:a', 3)).toThrow();
    expect(() => limiter.hit('locked:b', 3)).not.toThrow();
    expect(() => limiter.hit('auth:a', 3)).not.toThrow();
    now += RATE_LIMITS.windowMs;
    expect(() => limiter.hit('locked:a', 3)).not.toThrow();
  });

  it('Retry-After は最低1秒', () => {
    let now = 0;
    const limiter = createRateLimiter(() => now);
    limiter.hit('k', 1);
    now = RATE_LIMITS.windowMs - 1;
    expect(() => limiter.hit('k', 1)).toThrowError(
      expect.objectContaining({ retryAfterSeconds: 1 }) as Error,
    );
  });

  it('設計の値：ログイン系 20回/分、その他 600回/分、ロック中の ID は 3回/分', () => {
    expect(RATE_LIMITS).toMatchObject({
      authPerMinute: 20,
      generalPerMinute: 600,
      lockedAttemptsPerMinute: 3,
    });
  });

  it('ログイン系の API の判定：login・password・reauth・mfa/*', () => {
    for (const p of [
      '/api/v1/auth/login',
      '/api/v1/auth/password',
      '/api/v1/auth/reauth',
      '/api/v1/auth/mfa/verify',
      '/api/v1/auth/mfa/enroll',
      '/api/v1/auth/mfa/enroll/confirm',
    ]) {
      expect(isAuthPath(p), p).toBe(true);
    }
    for (const p of [
      '/api/v1/auth/session',
      '/api/v1/auth/logout',
      '/api/v1/users',
      '/api/v1/auth/loginx',
    ]) {
      expect(isAuthPath(p), p).toBe(false);
    }
  });

  it('接続元の数が上限を超えても、メモリを使い切らない', () => {
    let now = 0;
    const limiter = createRateLimiter(() => now);
    for (let i = 0; i < 50_100; i++) limiter.hit(`ip:${i}`, 5);
    now += RATE_LIMITS.windowMs * 2;
    expect(() => limiter.hit('ip:1', 5)).not.toThrow();
  });
});

describe('第二要素・再認証の利用者ごとの制限（SEC-053④）', () => {
  it('処理中にもう1件来たら 429 RATE_LIMITED。終わったら次を受け付ける', () => {
    const gate = createSensitiveGate({ now: () => 0 });
    const leave = gate.enter('u1');
    expect(() => gate.enter('u1')).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }));
    expect(() => gate.enter('u2')).not.toThrow(); // 別の利用者は影響を受けない
    leave();
    leave(); // 2回呼んでも安全
    expect(() => gate.enter('u1')).not.toThrow();
  });

  it('1分に5件まで。6件目は 429。窓が過ぎれば数え直す', () => {
    let now = 0;
    const gate = createSensitiveGate({ now: () => now });
    for (let i = 0; i < SENSITIVE_LIMITS.perMinute; i++) gate.enter('u1')();
    expect(() => gate.enter('u1')).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }));
    now += RATE_LIMITS.windowMs;
    expect(() => gate.enter('u1')).not.toThrow();
  });
});
