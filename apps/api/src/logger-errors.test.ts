import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, serializeError } from './logger.js';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _e, cb) {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  return { stream, text: () => lines.join('') };
}

/** pg の一意制約違反（detail に値が入る）に似たエラー。 */
function pgUniqueViolation(): Error {
  return Object.assign(
    new Error('duplicate key value violates unique constraint "uq_users_login_id"'),
    {
      code: '23505',
      detail: 'Key (login_id)=(taro.yamada) already exists.',
      where: 'SQL statement "INSERT ... password_hash=$argon2id$SECRETHASH"',
      parameters: ['taro.yamada', '$argon2id$SECRETHASH'],
    },
  );
}

/** Prisma 7（ドライバーアダプター）のエラーに似た形（meta に値・原因が入る）。 */
function prismaError(): Error {
  const cause = pgUniqueViolation();
  return Object.assign(new Error('Unique constraint failed on the fields: (`login_id`)'), {
    name: 'PrismaClientKnownRequestError',
    code: 'P2002',
    meta: {
      modelName: 'User',
      target: ['login_id'],
      driverAdapterError: {
        cause: { originalCode: '23505', detail: 'Key (login_id)=(taro.yamada)' },
      },
    },
    cause,
  });
}

describe('エラーのログ（SEC-041・RV0-017）', () => {
  it('pg のエラー：メッセージ・コード・SQLSTATE は残り、detail・where・parameters は出ない', () => {
    const { stream, text } = capture();
    createLogger({ logLevel: 'info' }, stream).error({ err: pgUniqueViolation() }, 'boom');
    const out = text();
    expect(out).toContain('uq_users_login_id');
    expect(out).toContain('"code":"23505"');
    expect(out).toContain('"sqlState":"23505"');
    for (const leaked of ['taro.yamada', 'SECRETHASH', 'already exists', 'parameters']) {
      expect(out, leaked).not.toContain(leaked);
    }
  });

  it('Prisma のエラー：meta（対象・値）を出さず、cause の連鎖も同じ項目だけ', () => {
    const { stream, text } = capture();
    createLogger({ logLevel: 'info' }, stream).error({ err: prismaError() }, 'boom');
    const out = text();
    expect(out).toContain('PrismaClientKnownRequestError');
    expect(out).toContain('"code":"P2002"');
    expect(out).toContain('"sqlState":"23505"');
    for (const leaked of [
      'taro.yamada',
      'SECRETHASH',
      'modelName',
      'driverAdapterError',
      'target',
    ]) {
      expect(out, leaked).not.toContain(leaked);
    }
  });

  it('Error でない値は種類だけ（中身を出さない）。cause の深さは限る', () => {
    expect(serializeError('password=hunter2')).toEqual({
      type: 'string',
      message: '(not an Error)',
    });
    let e: Error = new Error('base');
    for (let i = 0; i < 10; i++) e = new Error(`l${i}`, { cause: e });
    let depth = 0;
    for (let c = serializeError(e).cause; c; c = c.cause) depth++;
    expect(depth).toBeLessThanOrEqual(3);
  });
});
