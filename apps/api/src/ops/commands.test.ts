import { describe, expect, it, vi } from 'vitest';
import {
  enrollmentCodeMatches,
  hashEnrollmentCodeSha256,
  normalizeEnrollmentCode,
} from '../auth/enroll-code.js';
import { OPS_USAGE, parseOpsArgs, runOpsCommand, type OpsDeps } from './commands.js';

const UID = '3f2c9c7e-4a1b-4c52-9d3e-0123456789ab';

type QueryFn = OpsDeps['query'];

const STRONG_CODE = /：((?:[A-Z2-9]{4}-){6}[A-Z2-9]{2})\n$/;

function deps(query?: QueryFn) {
  const out: string[] = [];
  const q = vi.fn<QueryFn>(query ?? (() => Promise.resolve({ rows: [{ n: 0 }] })));
  const d: OpsDeps = {
    query: q,
    out: (t) => out.push(t),
  };
  return { d, out, query: q };
}

describe('parseOpsArgs', () => {
  it('値つきの引数・スイッチを読む', () => {
    const p = parseOpsArgs(['--user', UID, '--reason', 'r', '--execute']);
    expect(p.flags.get('--user')).toEqual([UID]);
    expect(p.switches.has('--execute')).toBe(true);
  });
  it('--name は廃止（名前を引数に渡さない。SEC-108 ①）', () => {
    expect(() => parseOpsArgs(['--name', '山田'])).toThrow('知らない引数');
  });
  it('知らない引数・値のない引数は使い方の誤り', () => {
    expect(() => parseOpsArgs(['--nope'])).toThrow('知らない引数');
    expect(() => parseOpsArgs(['--id'])).toThrow('値がありません');
    expect(() => parseOpsArgs(['--id', '--reason'])).toThrow('値がありません');
  });
});

describe('redact-history', () => {
  it('行 ID と理由だけを関数に渡す（伏せたい文字列は引数にない）', async () => {
    const { d, out, query } = deps();
    const code = await runOpsCommand(
      ['redact-history', '--id', '123', '--reason', '利用者の依頼'],
      d,
    );
    expect(code).toBe(0);
    expect(query).toHaveBeenCalledWith('SELECT ops_redact_history_value($1::bigint, $2)', [
      '123',
      '利用者の依頼',
    ]);
    expect(out.join('')).toContain('行 ID 123');
  });

  it('行 ID が整数でない・理由がない場合は DB を呼ばずに 2', async () => {
    for (const argv of [
      ['redact-history', '--id', 'abc', '--reason', 'x'],
      ['redact-history', '--id', '0', '--reason', 'x'],
      ['redact-history', '--id', '1; DROP TABLE x', '--reason', 'x'],
      ['redact-history', '--id', '1'],
    ]) {
      const { d, out, query } = deps();
      expect(await runOpsCommand(argv, d), argv.join(' ')).toBe(2);
      expect(query).not.toHaveBeenCalled();
      expect(out.join('')).toContain(OPS_USAGE);
    }
  });

  it('DB が拒否したら、その文を示して 1', async () => {
    const { d, out } = deps(() => Promise.reject(new Error('対象の変更履歴がありません')));
    expect(await runOpsCommand(['redact-history', '--id', '5', '--reason', 'x'], d)).toBe(1);
    expect(out.join('')).toContain('対象の変更履歴がありません');
  });
});

describe('replace-name', () => {
  function nameDeps(lines: string[], n = 0) {
    const base = deps(() => Promise.resolve({ rows: [{ n }] }));
    const queue = [...lines];
    const prompts: string[] = [];
    base.d.readSecret = (prompt) => {
      prompts.push(prompt);
      return Promise.resolve(queue.shift() ?? '');
    };
    return { ...base, prompts };
  }

  it('元の名前を画面に出さずに1行ずつ読み、既定は確認の実行（p_dry_run = true）。--execute で false', async () => {
    const a = nameDeps([' 山田 ', 'ヤマダ', ''], 4);
    expect(await runOpsCommand(['replace-name', '--user', UID, '--reason', '匿名化'], a.d)).toBe(0);
    expect(a.query.mock.calls[0]?.[1]).toEqual([UID, ['山田', 'ヤマダ'], '匿名化', true]);
    expect(a.out.join('')).toContain('4 行');
    expect(a.out.join('')).toContain('何も変えていません');
    expect(a.out.join('')).not.toContain('山田');

    const b = nameDeps(['山田', ''], 2);
    await runOpsCommand(['replace-name', '--user', UID, '--reason', '匿名化', '--execute'], b.d);
    expect(b.query.mock.calls[0]?.[1]).toEqual([UID, ['山田'], '匿名化', false]);
    expect(b.out.join('')).toContain('置き換えました');
  });

  it('利用者 ID が UUID でない・理由がない・名前が 0 件・多すぎる・長すぎる場合は DB を呼ばずに 2', async () => {
    const many = Array.from({ length: 21 }, (_, i) => `n${i}`);
    const cases: [string[], string[]][] = [
      [
        ['replace-name', '--user', 'x', '--reason', 'r'],
        ['山田', ''],
      ],
      [
        ['replace-name', '--user', UID],
        ['山田', ''],
      ],
      [['replace-name', '--user', UID, '--reason', 'r'], ['']],
      [['replace-name', '--user', UID, '--reason', 'r'], many],
      [
        ['replace-name', '--user', UID, '--reason', 'r'],
        ['あ'.repeat(101), ''],
      ],
    ];
    for (const [argv, lines] of cases) {
      const { d, query } = nameDeps(lines);
      expect(await runOpsCommand(argv, d), argv.join(' ')).toBe(2);
      expect(query).not.toHaveBeenCalled();
    }
  });

  it('対話入力が使えない環境では DB を呼ばずに 2', async () => {
    const { d, query } = deps();
    expect(await runOpsCommand(['replace-name', '--user', UID, '--reason', 'r'], d)).toBe(2);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('reset-mfa', () => {
  it('130 ビットの登録コードを作り、鍵を使わない SHA-256（印つき 33 バイト）だけを DB に渡し、平文は標準出力に1度だけ出す', async () => {
    const { d, out, query } = deps(() => Promise.resolve({ rows: [] }));
    expect(await runOpsCommand(['reset-mfa', '--user', UID, '--reason', '端末の紛失'], d)).toBe(0);
    const text = out.join('');
    const code = STRONG_CODE.exec(text)?.[1];
    expect(code).toBeDefined();
    const call = query.mock.calls[0] as unknown as [string, [string, string, Buffer]];
    expect(call[0]).toContain('ops_reset_mfa');
    expect(call[1][0]).toBe(UID);
    expect(call[1][2]).toHaveLength(33);
    expect(call[1][2][0]).toBe(1);
    expect(call[1][2].equals(hashEnrollmentCodeSha256(code as string))).toBe(true);
    // アプリの照合（鍵は SHA-256 方式では使わない）で、ハイフン・小文字でも一致する
    const anyKey = Buffer.alloc(32, 7);
    expect(enrollmentCodeMatches(anyKey, (code as string).toLowerCase(), call[1][2])).toBe(true);
    expect(normalizeEnrollmentCode(code as string)).toHaveLength(26);
    // 平文は DB への引数にない
    expect(JSON.stringify(call[1])).not.toContain(code as string);
    expect(text.split(code as string)).toHaveLength(2); // 1度だけ
  });

  it('環境変数 ENROLL_CODE_HMAC_KEY を要求しない（SEC-107）', async () => {
    const { d, query } = deps(() => Promise.resolve({ rows: [] }));
    expect(await runOpsCommand(['reset-mfa', '--user', UID, '--reason', 'r'], d)).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('DB が拒否（ほかに管理者がいるなど）したら、登録コードを出さずに 1', async () => {
    const { d, out } = deps(() =>
      Promise.reject(new Error('第二要素を登録済みの有効な管理者が他にいるため')),
    );
    expect(await runOpsCommand(['reset-mfa', '--user', UID, '--reason', 'r'], d)).toBe(1);
    expect(out.join('')).not.toMatch(/[A-Z2-9]{4}-[A-Z2-9]{4}-/);
  });
});

describe('bootstrap-admin', () => {
  const ok = ['bootstrap-admin', '--login-id', 'admin-x7k2', '--display-name', ' 管理者 太郎 '];
  function secretDeps(passwords: string[], errors: string[] = []) {
    const base = deps(() => Promise.resolve({ rows: [{ id: UID }] }));
    const queue = [...passwords];
    base.d.readSecret = () => Promise.resolve(queue.shift() ?? '');
    base.d.hashPassword = (pw) => Promise.resolve(`$argon2id$stub$${pw.length}`);
    base.d.passwordErrors = () => Promise.resolve(errors);
    return base;
  }

  it('パスワードを2回読み、ハッシュと登録コードの SHA-256（印つき）だけを渡す。パスワード・登録コードの平文は DB の引数と出力に残さない', async () => {
    const { d, out, query } = secretDeps(['Initial-Passw0rd-2026', 'Initial-Passw0rd-2026']);
    expect(await runOpsCommand(ok, d)).toBe(0);
    const call = query.mock.calls[0] as unknown as [string, [string, string, string, Buffer]];
    expect(call[0]).toContain('ops_create_first_admin');
    expect(call[1][0]).toBe('admin-x7k2');
    expect(call[1][1]).toBe('管理者 太郎');
    expect(call[1][2].startsWith('$argon2id$')).toBe(true);
    expect(call[1][3]).toHaveLength(33);
    expect(call[1][3][0]).toBe(1);
    const text = out.join('');
    expect(text).not.toContain('Initial-Passw0rd-2026');
    expect(JSON.stringify(call[1])).not.toContain('Initial-Passw0rd-2026');
    const code = STRONG_CODE.exec(text)?.[1];
    expect(code).toBeDefined();
    expect(call[1][3].equals(hashEnrollmentCodeSha256(code as string))).toBe(true);
    expect(JSON.stringify(call[1])).not.toContain(code as string);
  });

  it('確認の入力が違う・規則に合わない場合は、DB を呼ばずに 2（パスワードは出力しない）', async () => {
    const mismatch = secretDeps(['Initial-Passw0rd-2026', 'Other-Passw0rd-2026']);
    expect(await runOpsCommand(ok, mismatch.d)).toBe(2);
    expect(mismatch.query).not.toHaveBeenCalled();
    const weak = secretDeps(['password', 'password'], ['PASSWORD_TOO_SHORT']);
    expect(await runOpsCommand(ok, weak.d)).toBe(2);
    expect(weak.out.join('')).toContain('PASSWORD_TOO_SHORT');
    expect(weak.out.join('')).not.toContain('password,');
    expect(weak.query).not.toHaveBeenCalled();
  });

  it('ログイン ID の形式・表示名の長さ・対話入力の部品がない場合は 2。DB が拒否したら 1', async () => {
    const { d, query } = secretDeps(['a', 'a']);
    expect(
      await runOpsCommand(['bootstrap-admin', '--login-id', 'Admin', '--display-name', 'x'], d),
    ).toBe(2);
    expect(
      await runOpsCommand(['bootstrap-admin', '--login-id', 'ab', '--display-name', 'x'], d),
    ).toBe(2);
    expect(
      await runOpsCommand(
        ['bootstrap-admin', '--login-id', 'admin-1', '--display-name', 'あ'.repeat(51)],
        d,
      ),
    ).toBe(2);
    expect(query).not.toHaveBeenCalled();
    expect(await runOpsCommand(ok, deps().d)).toBe(2); // readSecret なし
    const rejected = secretDeps(['Initial-Passw0rd-2026', 'Initial-Passw0rd-2026']);
    rejected.d.query = () => Promise.reject(new Error('有効な管理者がすでにいるため'));
    expect(await runOpsCommand(ok, rejected.d)).toBe(1);
    expect(rejected.out.join('')).not.toMatch(/[A-Z2-9]{4}-[A-Z2-9]{4}-/);
  });

  it('表示名は画面と同じ規則で検査する（制御文字・方向制御文字・予約の接頭辞は 2。RV7-006）', async () => {
    const bad = ['管理者\u202Eevil', '管理者\u0007', '管理者\u200B太郎', '匿名化済み-1', '   '];
    for (const name of bad) {
      const { d, query } = secretDeps(['Initial-Passw0rd-2026', 'Initial-Passw0rd-2026']);
      const argv = ['bootstrap-admin', '--login-id', 'admin-1', '--display-name', name];
      expect(await runOpsCommand(argv, d), JSON.stringify(name)).toBe(2);
      expect(query).not.toHaveBeenCalled();
    }
  });
});

describe('コマンド名', () => {
  it('知らないコマンド・コマンドなしは 2', async () => {
    expect(await runOpsCommand(['drop-all'], deps().d)).toBe(2);
    expect(await runOpsCommand([], deps().d)).toBe(2);
  });
});
