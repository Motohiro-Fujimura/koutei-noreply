import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, pathOnly } from './logger.js';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  const parsed = () =>
    lines
      .flatMap((l) => l.split('\n').filter(Boolean))
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { stream, lines, parsed };
}

describe('構造化ログ', () => {
  it('JSON で ISO 8601 の時刻とレベル名を出す', () => {
    const { stream, parsed } = capture();
    createLogger({ logLevel: 'info' }, stream).info({ op: 'x' }, 'hello');
    const [row] = parsed();
    expect(row).toMatchObject({ level: 'info', msg: 'hello', op: 'x' });
    expect(String(row?.['time'])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('秘密の項目名（パスワード・トークン・Cookie など）は値を伏せる', () => {
    const { stream, lines } = capture();
    createLogger({ logLevel: 'info' }, stream).info(
      {
        password: 'hunter2hunter2',
        user: { newPassword: 'abc', csrfToken: 'tok', enrollmentCode: '123456' },
        headers: { cookie: '__Host-sid=abc', authorization: 'Bearer x' },
      },
      'login',
    );
    const out = lines.join('');
    for (const secret of ['hunter2hunter2', 'abc"', 'tok"', '123456', '__Host-sid', 'Bearer']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('[REDACTED]');
  });

  it('要求のログはクエリ文字列・本文・ヘッダーを含めない', () => {
    const { stream, lines } = capture();
    createLogger({ logLevel: 'info' }, stream).info(
      {
        req: {
          id: 'rid',
          method: 'POST',
          url: '/api/v1/auth/login?token=SECRETTOKEN',
          headers: { cookie: 'sid=SECRETCOOKIE' },
          body: { password: 'SECRETBODY' },
        },
      },
      'incoming request',
    );
    const out = lines.join('');
    expect(out).toContain('/api/v1/auth/login');
    expect(out).toContain('"requestId":"rid"');
    for (const secret of ['SECRETTOKEN', 'SECRETCOOKIE', 'SECRETBODY']) {
      expect(out).not.toContain(secret);
    }
  });

  it('LOG_LEVEL 未満は出さない', () => {
    const { stream, lines } = capture();
    const log = createLogger({ logLevel: 'warn' }, stream);
    log.info('x');
    log.warn('y');
    expect(lines).toHaveLength(1);
  });
});

describe('pathOnly', () => {
  it('クエリ文字列を除く', () => {
    expect(pathOnly('/a/b?x=1&y=2')).toBe('/a/b');
    expect(pathOnly('/a/b')).toBe('/a/b');
    expect(pathOnly('/?')).toBe('/');
  });
});
