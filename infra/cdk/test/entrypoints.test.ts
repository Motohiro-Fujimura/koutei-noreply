import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { JOBS } from '../lib/jobs.js';
import { buildEnv } from './helpers.js';

/**
 * ファミリーごとの entrypoint（docker/bin/*.sh）の試験（SEC-115・ADR-010 3. の 3.）。
 * 許可した引数・環境変数だけを受け付け、それ以外は何も実行せず終了コード 2 で止まること。
 * 実際のコマンド（node・prisma・pg_dump・aws・sleep）は、呼び出しを記録するだけの偽物に差し替える。
 * シェルは POSIX sh（CI は Ubuntu の dash）。Windows の Git Bash は MSYS が余計な環境変数（MSYSTEM など）を足すため、
 * 試験用に複製した lib.sh の許可リストへそれらだけ加える（本物のスクリプトは変えない）。
 */

const hasSh = spawnSync('sh', ['-c', 'true']).status === 0;
const posix = process.platform !== 'win32';
const REPO = resolve(import.meta.dirname, '..', '..', '..');

/** Windows の Git Bash へは、/c/... の形のパスを渡す（$0 の場所の計算が / 区切りに頼るため）。 */
const toPosix = (p: string): string =>
  p
    .split(String.fromCharCode(92))
    .join('/')
    .replace(/^([A-Za-z]):/, (_m, d: string) => '/' + d.toLowerCase());

let root: string;
const log = () =>
  existsSync(join(root, 'calls.log')) ? readFileSync(join(root, 'calls.log'), 'utf8') : '';
/** 偽のコマンドが受け取った環境変数の名前（1行1件。値は記録しない） */
const envNames = () =>
  existsSync(join(root, 'envs.log')) ? readFileSync(join(root, 'envs.log'), 'utf8') : '';

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'koutei-entry-'));
  cpSync(join(REPO, 'docker', 'bin'), join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'stubs'));
  mkdirSync(join(root, 'migrate', 'node_modules', '.bin'), { recursive: true });
  // 呼び出しと、受け取った環境変数の名前（値は記録しない。RV6-030）を記録する
  const stub =
    '#!/bin/sh\nprintf \'%s\\n\' "$(basename "$0") $*" >> "$(dirname "$0")/__UP__/calls.log"\n' +
    // Linux では /proc/<pid>/environ を読む（env・シェル経由だと dash が識別子でない名前を落とすため、記録が確かでない。RV6-033）。
    // /proc がない（Windows の Git Bash など）ときだけ env にする
    'if [ -r "/proc/$$/environ" ]; then tr \'\\0\' \'\\n\' < "/proc/$$/environ" | cut -d= -f1; ' +
    'else env | while IFS= read -r l; do case $l in *=*) printf \'%s\\n\' "${l%%=*}" ;; esac; done; fi ' +
    '>> "$(dirname "$0")/__UP__/envs.log"\n';
  for (const name of ['node', 'sleep', 'pg_dump', 'aws']) {
    const p = join(root, 'stubs', name);
    writeFileSync(p, stub.replaceAll('__UP__', '..'));
    chmodSync(p, 0o755);
  }
  if (!posix) {
    // Windows の Git Bash（MSYS）が足す環境変数だけ、試験用の複製の許可リストに加える（本物のスクリプトは変えない）
    const lib = join(root, 'bin', 'lib.sh');
    writeFileSync(
      lib,
      readFileSync(lib, 'utf8').replace(
        'PATH | HOME | HOSTNAME',
        'MSYSTEM | SYSTEMROOT | WINDIR | SYSTEMDRIVE | HOMEDRIVE | HOMEPATH | USERDOMAIN | USERPROFILE | USERNAME | LOGONSERVER | TEMP | TMP | COMSPEC | PATH | HOME | HOSTNAME',
      ),
    );
  }
  writeFileSync(join(root, 'build-id'), 'b-1-abcdef01234'); // イメージのビルド時に書くファイル（RV6-018）
  // lib.sh は PATH を固定する（RV6-023）。試験では、偽のコマンドの置き場所を先頭に足した複製にする
  const posixStubs = join(root, 'stubs')
    .replace(/\\/g, '/')
    .replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`);
  const libPath = join(root, 'bin', 'lib.sh');
  const pinned = 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  const libText = readFileSync(libPath, 'utf8');
  if (!libText.includes(pinned)) throw new Error('lib.sh の PATH の固定の行が変わった');
  writeFileSync(libPath, libText.replace(pinned, `PATH="${posixStubs}:${pinned.slice(5)}"`));
  // env が使えない場合の試験用：絶対パスの env を存在しない場所にした複製
  cpSync(join(root, 'bin'), join(root, 'bin-noenv'), { recursive: true });
  const noEnvLib = join(root, 'bin-noenv', 'lib.sh');
  writeFileSync(
    noEnvLib,
    readFileSync(noEnvLib, 'utf8').replace('/usr/bin/env', '/nonexistent/env'),
  );
  // PATH の乗っ取りの試験用：何も出力しない偽の env・sed
  mkdirSync(join(root, 'fakebin'));
  for (const name of ['env', 'sed']) {
    const p = join(root, 'fakebin', name);
    writeFileSync(p, '#!/bin/sh\nexit 0\n');
    chmodSync(p, 0o755);
  }
  const prisma = join(root, 'migrate', 'node_modules', '.bin', 'prisma');
  writeFileSync(prisma, stub.replaceAll('__UP__', '../../..'));
  chmodSync(prisma, 0o755);
});

function run(script: string, args: string[], env: Record<string, string> = {}) {
  writeFileSync(join(root, 'calls.log'), '');
  writeFileSync(join(root, 'envs.log'), '');
  const r = spawnSync('sh', [toPosix(join(root, 'bin', script)), ...args], {
    env: {
      PATH: `${join(root, 'stubs')}${delimiter}${process.env['PATH'] ?? ''}`,
      ...(process.platform === 'win32' ? { SystemRoot: process.env['SystemRoot'] ?? '' } : {}),
      ...env,
    },
    encoding: 'utf8',
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, calls: log(), envNames: envNames() };
}

const DB = 'postgresql://app_x:secret-value@db.example.invalid:5432/koutei?sslmode=verify-full';
const DB_MIGRATE =
  'postgresql://app_x:secret-value@db.example.invalid:5432/koutei?sslmode=require&sslaccept=strict';
const ENV = {
  migrate: { NODE_ENV: 'production', MIGRATION_DATABASE_URL: DB_MIGRATE },
  smoke: {
    NODE_ENV: 'production',
    SMOKE_BASE_URL: 'https://koutei.example.invalid:8443',
    BUILD_ID: 'b-1-abcdef01234',
  },
  purge: { NODE_ENV: 'production', DATABASE_URL: DB, LOG_LEVEL: 'info' },
  backup: {
    NODE_ENV: 'production',
    BACKUP_S3_BUCKET: 'koutei-prod-logical-backup-222222222222',
    BACKUP_S3_REGION: 'ap-northeast-3',
    BACKUP_DATABASE_URL: DB,
  },
  app: {
    NODE_ENV: 'production',
    PORT: '3000',
    BUILD_ID: 'b-1-abcdef01234',
    WEB_DIST_DIR: '/app/web',
    DATABASE_URL: DB,
    LOGIN_KEY_HMAC_KEY: 'x',
    ENROLL_CODE_HMAC_KEY: 'y',
    TOTP_ENCRYPTION_KEYS: '1:z',
  },
  ops: {
    NODE_ENV: 'production',
    OPS_DATABASE_URL: 'postgresql://app_ops@db.example.invalid:5432/koutei',
  },
  restore: { NODE_ENV: 'production' },
} as const;

describe.skipIf(!hasSh)(
  'entrypoint：許可していない引数は、何も実行せず終了コード 2（command の上書きの封じ込め）',
  () => {
    const cases: Array<[string, string[], Record<string, string>]> = [
      ['migrate-entrypoint.sh', [], ENV.migrate],
      ['migrate-entrypoint.sh', ['deploy', 'x'], ENV.migrate],
      ['migrate-entrypoint.sh', ['reset'], ENV.migrate],
      ['migrate-entrypoint.sh', ['sh', '-c', 'id'], ENV.migrate],
      // 接続文字列に証明書を検証する指定がなければ拒否（RV6-020）
      [
        'migrate-entrypoint.sh',
        ['deploy'],
        { ...ENV.migrate, MIGRATION_DATABASE_URL: DB_MIGRATE.replace('&sslaccept=strict', '') },
      ],
      [
        'purge-entrypoint.sh',
        ['purge'],
        { ...ENV.purge, DATABASE_URL: DB.replace('verify-full', 'require') },
      ],
      ['app-entrypoint.sh', [], { ...ENV.app, DATABASE_URL: DB.replace('verify-full', 'require') }],
      // イメージのビルド ID（/app/build-id）と BUILD_ID が違えば拒否（RV6-018）
      ['app-entrypoint.sh', [], { ...ENV.app, BUILD_ID: 'other-build' }],
      ['migrate-entrypoint.sh', ['--help'], ENV.migrate],
      ['smoke-entrypoint.sh', [], ENV.smoke],
      ['smoke-entrypoint.sh', ['run', 'x'], ENV.smoke],
      ['smoke-entrypoint.sh', ['node', '-e', '1'], ENV.smoke],
      ['backup-entrypoint.sh', [], ENV.backup],
      ['backup-entrypoint.sh', ['restore'], ENV.backup],
      ['backup-entrypoint.sh', ['backup', '--dbname', 'x'], ENV.backup],
      ['purge-entrypoint.sh', [], ENV.purge],
      ['purge-entrypoint.sh', ['--hourly'], ENV.purge],
      ['purge-entrypoint.sh', ['purge', '--hourly', '--targets', 'sessions'], ENV.purge],
      ['purge-entrypoint.sh', ['purge', '--targets'], ENV.purge],
      ['purge-entrypoint.sh', ['purge', '--targets', 'sessions,users'], ENV.purge],
      ['purge-entrypoint.sh', ['purge', '--targets', 'sessions,'], ENV.purge],
      ['purge-entrypoint.sh', ['purge', '--unknown'], ENV.purge],
      ['purge-entrypoint.sh', ['purge', 'extra'], ENV.purge],
      ['purge-entrypoint.sh', ['sh', '-c', 'id'], ENV.purge],
      ['app-entrypoint.sh', ['--inspect'], ENV.app],
      ['app-entrypoint.sh', ['sh'], ENV.app],
      ['ops-entrypoint.sh', ['sh'], ENV.ops],
      ['restore-entrypoint.sh', ['sh'], ENV.restore],
    ];
    for (const [script, args, env] of cases) {
      it(`${script} ${JSON.stringify(args)}`, () => {
        const r = run(script, args, env);
        expect(r.code).toBe(2);
        expect(r.calls).toBe('');
        expect(r.out).not.toContain('secret-value');
      });
    }
  },
);

describe.skipIf(!hasSh)(
  'entrypoint：許可していない環境変数は、名前だけを示して終了コード 2（値は表示しない）',
  () => {
    const bad: Array<[string, string]> = [
      ['NODE_OPTIONS', '--require /tmp/evil.js'],
      ['LD_PRELOAD', '/tmp/evil.so'],
      ['PGPASSWORD', 'top-secret-pw'],
      ['AWS_ENDPOINT_URL', 'https://evil.example.invalid'],
      ['AWS_CA_BUNDLE', '/tmp/ca'],
      ['HTTPS_PROXY', 'http://evil.example.invalid'],
      ['ENROLL_CODE_HMAC_KEY', 'top-secret-pw'], // ops・migrate などには渡さない（SEC-107）
      ['MIGRATION_DATABASE_URL', DB], // migrate 以外には注入しない
    ];
    const families = [
      ['migrate-entrypoint.sh', ['deploy'], ENV.migrate],
      ['smoke-entrypoint.sh', ['run'], ENV.smoke],
      ['purge-entrypoint.sh', ['purge'], ENV.purge],
      ['backup-entrypoint.sh', ['backup'], ENV.backup],
      ['ops-entrypoint.sh', [], ENV.ops],
      ['restore-entrypoint.sh', [], ENV.restore],
    ] as const;
    for (const [script, args, env] of families) {
      for (const [name, value] of bad) {
        if (script === 'migrate-entrypoint.sh' && name === 'MIGRATION_DATABASE_URL') continue;
        // Windows の Git Bash は LD_PRELOAD を子プロセスへ通さない（終了コードが変わる）ため、POSIX だけで確かめる
        it.skipIf(!posix && name === 'LD_PRELOAD')(`${script} に ${name}`, () => {
          const r = run(script, [...args], { ...env, [name]: value });
          expect(r.code).toBe(2);
          expect(r.calls).toBe('');
          // glibc のローダーは、読み込めない LD_PRELOAD の値を自分のエラー行（ERROR: ld.so: …）に出す。スクリプトの出力だけを見る
          const own = r.out
            .split('\n')
            .filter((l) => !l.startsWith('ERROR: ld.so:'))
            .join('\n');
          expect(own).not.toContain(value);
          expect(r.out).not.toContain('secret-value');
          if (posix) expect(r.out).toContain(name);
        });
      }
    }
  },
);

describe.skipIf(!hasSh)(
  'entrypoint：許可した引数・環境変数だけなら、固定のコマンドを実行する',
  () => {
    it('migrate：prisma migrate deploy（設定は prisma.config.ts）', () => {
      const r = run('migrate-entrypoint.sh', ['deploy'], ENV.migrate);
      expect(r.code).toBe(0);
      expect(r.calls.trim()).toBe('prisma migrate deploy --config ./prisma.config.ts');
      expect(r.out).not.toContain('secret-value');
    });

    it('migrate・purge・app・backup：RDS の証明書を検証しない指定の接続文字列は実行しない（RV6-020）', () => {
      const cases: Array<[string, string[], Record<string, string>]> = [
        [
          'migrate-entrypoint.sh',
          ['deploy'],
          { ...ENV.migrate, MIGRATION_DATABASE_URL: DB_MIGRATE.replace('require', 'disable') },
        ],
        [
          'purge-entrypoint.sh',
          ['purge'],
          { ...ENV.purge, DATABASE_URL: DB.replace('verify-full', 'disable') },
        ],
        [
          'backup-entrypoint.sh',
          ['backup'],
          { ...ENV.backup, BACKUP_DATABASE_URL: DB.replace('verify-full', 'require') },
        ],
      ];
      for (const [script, args, env] of cases) {
        const r = run(script, args, env);
        expect(r.code, script).toBe(2);
        expect(r.calls).toBe('');
      }
    });

    it('migrate：接続文字列の形が違えば実行しない', () => {
      const r = run('migrate-entrypoint.sh', ['deploy'], {
        ...ENV.migrate,
        MIGRATION_DATABASE_URL: 'mysql://x',
      });
      expect(r.code).toBe(2);
      expect(r.calls).toBe('');
    });

    it('smoke：smoke.mjs を node で実行', () => {
      const r = run('smoke-entrypoint.sh', ['run'], ENV.smoke);
      expect(r.code).toBe(0);
      expect(r.calls).toMatch(/^node .*\/bin\/smoke\.mjs$/m);
    });

    it('purge：引数なし（purge）・--hourly・--targets を jobs.js へそのまま渡す', () => {
      for (const args of [
        ['purge'],
        ['purge', '--hourly'],
        ['purge', '--targets', 'sessions,csv_imports'],
      ]) {
        const r = run('purge-entrypoint.sh', args, ENV.purge);
        expect(r.code, args.join(' ')).toBe(0);
        expect(r.calls.trim()).toMatch(new RegExp(`^node .*/dist/jobs\\.js ${args.join(' ')}$`));
      }
    });

    it('app：BUILD_ID がイメージのビルド ID と同じときだけ起動する', () => {
      expect(run('app-entrypoint.sh', [], ENV.app).code).toBe(0);
      expect(run('app-entrypoint.sh', [], { ...ENV.app, BUILD_ID: 'other' }).code).toBe(2);
    });

    it('app：server.js を起動（引数なし）', () => {
      const r = run('app-entrypoint.sh', [], ENV.app);
      expect(r.code).toBe(0);
      expect(r.calls).toMatch(/^node .*\/dist\/server\.js$/m);
    });

    it('app：WEB_DIST_DIR・BUILD_ID が空なら起動しない（画面を配れない・ビルド ID なし）', () => {
      for (const k of ['WEB_DIST_DIR', 'BUILD_ID'] as const) {
        const r = run('app-entrypoint.sh', [], { ...ENV.app, [k]: '' });
        expect(r.code, k).toBe(2);
        expect(r.calls).toBe('');
      }
    });

    it('ops：何も実行せず待つ（sleep infinity）。シークレットなし', () => {
      const r = run('ops-entrypoint.sh', [], ENV.ops);
      expect(r.code).toBe(0);
      expect(r.calls.trim()).toBe('sleep infinity');
    });

    it('restore：待ちに上限がある（3時間で警告の行、4時間で終了。infinity は使わない。SEC-125）', () => {
      const r = run('restore-entrypoint.sh', [], ENV.restore);
      expect(r.code).toBe(0);
      expect(r.calls.trim().split('\n')).toEqual(['sleep 10800', 'sleep 3600']);
      expect(r.out).toContain('restore: 稼働が3時間を超えました');
      expect(
        readFileSync(join(REPO, 'docker', 'bin', 'restore-entrypoint.sh'), 'utf8'),
      ).not.toContain('infinity');
    });

    it('backup：pg_dump・S3 の保存に失敗したら終了コード 1（検証の失敗の 2 と区別する）', () => {
      for (const failing of ['pg_dump', 'aws']) {
        const p = join(root, 'stubs', failing);
        const original = readFileSync(p, 'utf8');
        writeFileSync(p, original + 'exit 1\n');
        try {
          const r = run('backup-entrypoint.sh', ['backup'], ENV.backup);
          expect(r.code, failing).toBe(1);
          expect(r.out).not.toContain('secret-value');
        } finally {
          writeFileSync(p, original);
        }
      }
    });

    it('識別子の形でない名前の環境変数は拒否する（SEC-130 ①）', () => {
      // Windows は、識別子でない名前の環境変数を子へ渡せない
      if (!posix) return;
      for (const name of ['A-B', 'A.B', '1AB']) {
        const r = run('ops-entrypoint.sh', [], { ...ENV.ops, [name]: 'x' });
        // busybox ash・bash は名前を見て拒否する（2）。dash は識別子でない名前の変数を子へ渡さない（検査の前に消える）ため 0
        // になりうるが、その場合も、固定のコマンドにその変数は渡らない
        expect([0, 2], name).toContain(r.code);
        if (r.code === 2) expect(r.calls).toBe('');
        // どちらの場合も、偽の node・sleep に、識別子でない名前の変数は渡らない（dash は消す。拒否なら何も実行しない）
        expect(r.envNames.split('\n'), name).not.toContain(name);
        // 0 で終わったなら、偽のコマンドが実際に呼ばれ、環境変数の名前を記録できている（記録の仕組みの確認）
        if (r.code === 0) expect(r.envNames.split('\n'), name).toContain('NODE_ENV');
      }
    });

    it('backup：pg_dump（カスタム形式）→ 大阪の S3 へ保存。接続文字列は表示しない', () => {
      const r = run('backup-entrypoint.sh', ['backup'], ENV.backup);
      expect(r.code).toBe(0);
      expect(r.calls).toMatch(
        /pg_dump --format=custom --no-owner --file=\/tmp\/koutei-.*\.dump --dbname=/,
      );
      expect(r.calls).toMatch(
        /aws s3 cp \/tmp\/koutei-.*\.dump s3:\/\/koutei-prod-logical-backup-222222222222\/logical\/\d{4}\/\d{2}\/\d{2}\/koutei-.*\.dump --region ap-northeast-3/,
      );
      expect(r.out).not.toContain('secret-value');
    });

    it('backup：sslmode=verify-full がない接続文字列・大阪以外のリージョン・不正なバケット名は実行しない', () => {
      for (const env of [
        { ...ENV.backup, BACKUP_DATABASE_URL: DB.replace('verify-full', 'require') },
        { ...ENV.backup, BACKUP_S3_REGION: 'ap-northeast-1' },
        { ...ENV.backup, BACKUP_S3_BUCKET: 'Bad Bucket;rm' },
      ]) {
        const r = run('backup-entrypoint.sh', ['backup'], env);
        expect(r.code).toBe(2);
        expect(r.calls).toBe('');
      }
    });

    it('必須の環境変数が空なら実行しない（smoke・backup）', () => {
      expect(run('smoke-entrypoint.sh', ['run'], { ...ENV.smoke, BUILD_ID: '' }).code).toBe(2);
      expect(
        run('backup-entrypoint.sh', ['backup'], { ...ENV.backup, BACKUP_S3_BUCKET: '' }).code,
      ).toBe(2);
    });
  },
);

describe('lib/jobs.ts と docker/bin の対応（entryPoint が実在する）', () => {
  it('JOBS の entryPoint は、docker/bin のスクリプトと1対1に対応する', () => {
    for (const [family, job] of Object.entries(JOBS)) {
      const file = job.entryPoint[0]?.replace('/app/bin/', '') ?? '';
      expect(existsSync(join(REPO, 'docker', 'bin', file)), `${family}: ${file}`).toBe(true);
      expect(job.entryPoint, family).toHaveLength(1);
    }
  });

  it('スクリプトは LF 改行で、POSIX sh の shebang を持つ（CRLF だとコンテナで動かない）', () => {
    for (const job of Object.values(JOBS)) {
      const file = join(REPO, 'docker', 'bin', job.entryPoint[0]?.replace('/app/bin/', '') ?? '');
      const text = readFileSync(file, 'utf8');
      expect(text.startsWith('#!/bin/sh\n')).toBe(true);
      expect(text).not.toContain('\r');
    }
  });
});

/** Dockerfile の ENV の行（名前と値）。イメージの ENV をそのまま再現する（RV6-015）。 */
function dockerfileEnv(): Record<string, string> {
  const text = readFileSync(join(REPO, 'Dockerfile'), 'utf8');
  const m = /^ENV ((?:.*\\\n)*.*)$/m.exec(text);
  if (!m?.[1]) throw new Error('Dockerfile に ENV がありません');
  const out: Record<string, string> = {};
  for (const kv of m[1].replace(/\\\n/g, ' ').split(/\s+/).filter(Boolean)) {
    const i = kv.indexOf('=');
    out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}

describe.skipIf(!hasSh)(
  'イメージの ENV とタスク定義の環境変数を合わせて、すべての entrypoint が起動できる（終了コード 2 にならない。RV6-015）',
  () => {
    const imageEnv = dockerfileEnv();
    // コンテナの基盤・ECS が入れる環境変数（Docker 公式の node イメージの ENV と、Fargate が注入するもの）
    const platformEnv: Record<string, string> = {
      NODE_VERSION: '24.0.0',
      YARN_VERSION: '1.22.22',
      HOSTNAME: 'ip-10-20-1-5.ap-northeast-1.compute.internal',
      HOME: '/',
      AWS_REGION: 'ap-northeast-1',
      AWS_DEFAULT_REGION: 'ap-northeast-1',
      AWS_EXECUTION_ENV: 'AWS_ECS_FARGATE',
      AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:
        '/v2/credentials/00000000-0000-0000-0000-000000000000',
      ECS_CONTAINER_METADATA_URI: 'http://169.254.170.2/v3/abc',
      ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/abc',
      ECS_AGENT_URI: 'http://169.254.170.2/api/abc',
    };
    const secretValue = (name: string): string =>
      name === 'MIGRATION_DATABASE_URL' ? DB_MIGRATE : name.endsWith('DATABASE_URL') ? DB : 'x';

    interface Def {
      Family: string;
      ContainerDefinitions: Array<{
        EntryPoint: string[];
        Command?: string[];
        Environment?: Array<{ Name: string; Value: unknown }>;
        Secrets?: Array<{ Name: string }>;
      }>;
    }
    const built = buildEnv('prod', {
      appBuildId: 'b-1-abcdef01234',
      jobsBuildId: 'b-1-abcdef01234',
    });
    const defs = Object.values(built.t.app.findResources('AWS::ECS::TaskDefinition')).map(
      (r) => r['Properties'] as Def,
    );

    it('Dockerfile の ENV は、すべての entrypoint が許可している名前だけ（WEB_DIST_DIR などの app 専用の名前を置かない）', () => {
      expect(Object.keys(imageEnv).sort()).toEqual(['NODE_ENV', 'NODE_EXTRA_CA_CERTS']);
    });

    it('タスク定義は7つ（app・migrate・smoke・ops・backup・purge・restore）', () => {
      expect(defs).toHaveLength(7);
    });

    for (const def of defs) {
      const c = def.ContainerDefinitions[0];
      const script = c?.EntryPoint[0]?.split('/').pop() ?? '';
      it(`${def.Family}：${script}（command ${JSON.stringify(c?.Command ?? [])}）`, () => {
        const env: Record<string, string> = { ...platformEnv, ...imageEnv };
        for (const e of c?.Environment ?? []) {
          // 値が参照（DB のエンドポイントなど）のものは、形だけ合わせた文字列にする
          env[e.Name] =
            typeof e.Value === 'string'
              ? e.Value
              : 'postgresql://app_ops@h:5432/koutei?sslmode=verify-full';
        }
        for (const sec of c?.Secrets ?? []) env[sec.Name] = secretValue(sec.Name);
        const r = run(script, c?.Command ?? [], env);
        expect(r.code, r.out).toBe(0);
        expect(r.out).not.toContain('entrypoint:');
        expect(r.calls).not.toBe('');
      });
    }

    it('（再現）app 専用の WEB_DIST_DIR をイメージの ENV に置くと、app 以外は起動しない（置いてはいけない理由）', () => {
      const r = run('migrate-entrypoint.sh', ['deploy'], {
        ...platformEnv,
        ...imageEnv,
        WEB_DIST_DIR: '/app/web',
        ...ENV.migrate,
      });
      expect(r.code).toBe(2);
      expect(r.out).toContain('WEB_DIST_DIR');
    });
  },
);

describe.skipIf(!hasSh)(
  'entrypoint：PATH の乗っ取り・環境変数の一覧が取れない場合は検査が素通りにならない（RV6-023）',
  () => {
    it('PATH を偽の env・sed の置き場所に上書きしても、固定した PATH と絶対パスの env で検査され、NODE_OPTIONS は拒否される', () => {
      const r = run('ops-entrypoint.sh', [], {
        ...ENV.ops,
        PATH: `${join(root, 'fakebin')}${delimiter}${process.env['PATH'] ?? ''}`,
        NODE_OPTIONS: '--require=/tmp/evil.js',
      });
      expect(r.code).toBe(2);
      expect(r.calls).toBe('');
      expect(r.out).toContain('NODE_OPTIONS');
    });

    it('PATH を存在しない場所に壊して起動しても、purge・smoke の注入（NODE_OPTIONS）は拒否される', () => {
      for (const [script, args, env] of [
        ['purge-entrypoint.sh', ['purge'], ENV.purge],
        ['smoke-entrypoint.sh', ['run'], ENV.smoke],
      ] as const) {
        writeFileSync(join(root, 'calls.log'), '');
        // sh の場所を先に求めてから PATH を壊して、スクリプトを起動する（spawn は子の PATH で sh を探せないため）
        const r = spawnSync(
          'sh',
          [
            '-c',
            'SH=$(command -v sh); PATH=/nonexistent; export PATH; exec "$SH" "$0" "$@"',
            toPosix(join(root, 'bin', script)),
            ...args,
          ],
          {
            env: {
              PATH: process.env['PATH'] ?? '',
              ...env,
              NODE_OPTIONS: '--require=/tmp/evil.js',
            },
            encoding: 'utf8',
          },
        );
        expect(r.status, script).toBe(2);
        expect(log()).toBe('');
      }
    });

    it('env が動かない（一覧が取れない）ときは、検査できないので止まる', () => {
      writeFileSync(join(root, 'calls.log'), '');
      const r = spawnSync('sh', [toPosix(join(root, 'bin-noenv', 'ops-entrypoint.sh'))], {
        env: { PATH: process.env['PATH'] ?? '', ...ENV.ops },
        encoding: 'utf8',
      });
      expect(r.status).toBe(2);
      expect(`${r.stdout}${r.stderr}`).toContain('検査できない');
      expect(log()).toBe('');
    });

    it('NODE_ENV がない（一覧が取れていることの確認ができない）ときは止まる', () => {
      const r = run('restore-entrypoint.sh', [], {});
      expect(r.code).toBe(2);
      expect(r.calls).toBe('');
    });

    it('値に改行を含む環境変数：続きの行の「名前」を表示せず、固定の文で拒否する（RV6-026）', () => {
      const r = run('ops-entrypoint.sh', [], {
        ...ENV.ops,
        NODE_EXTRA_CA_CERTS: 'x\nSECRETLEAK=abc',
      });
      expect(r.code).toBe(2);
      expect(r.out).not.toContain('SECRETLEAK');
      expect(r.out).toContain('改行');
    });

    it('接続文字列の sslmode が重複・別の値との併記なら拒否する（SEC-134）', () => {
      for (const [script, args, env, key] of [
        ['purge-entrypoint.sh', ['purge'], ENV.purge, 'DATABASE_URL'],
        ['app-entrypoint.sh', [], ENV.app, 'DATABASE_URL'],
        ['migrate-entrypoint.sh', ['deploy'], ENV.migrate, 'MIGRATION_DATABASE_URL'],
      ] as const) {
        const base = (env as Record<string, string>)[key] ?? '';
        for (const dup of [
          `${base}&sslmode=disable`,
          base.replace('?', '?sslmode=disable&'),
          `${base}&sslmode=verify-full`,
        ]) {
          const r = run(script, [...args], { ...env, [key]: dup });
          expect(r.code, `${script} ${dup}`).toBe(2);
          expect(r.calls).toBe('');
        }
      }
    });
  },
);

describe.skipIf(!hasSh)('docker/ のシェルスクリプトの構文（sh -n）と改行', () => {
  const files = [
    join(REPO, 'docker', 'verify-image.sh'),
    ...readdirSync(join(REPO, 'docker', 'bin'))
      .filter((f) => f.endsWith('.sh'))
      .map((f) => join(REPO, 'docker', 'bin', f)),
  ];
  for (const f of files) {
    it(f.split(/[\\/]/).slice(-2).join('/'), () => {
      const text = readFileSync(f, 'utf8');
      // lib.sh は読み込まれるファイル（shebang なし）
      if (!f.endsWith('lib.sh')) expect(text.startsWith('#!/bin/sh\n')).toBe(true);
      expect(text).not.toContain('\r');
      expect(spawnSync('sh', ['-n', toPosix(f)], { encoding: 'utf8' }).status).toBe(0);
    });
  }

  it('verify-image.sh：Docker がない・引数が足りないときは終了コード 2（手元で最初に出会う失敗が分かりやすい）', () => {
    expect(spawnSync('sh', [toPosix(join(REPO, 'docker', 'verify-image.sh'))]).status).toBe(2);
  });
});

describe.skipIf(!hasSh || !existsSync('/proc/self/environ'))(
  '偽のコマンドの環境変数の記録（RV6-033）',
  () => {
    it('識別子でない名前（a-b）の環境変数も記録できる（記録が確かでないと「渡っていない」の検査が空振りする）', () => {
      writeFileSync(join(root, 'calls.log'), '');
      writeFileSync(join(root, 'envs.log'), '');
      // dash を経由せず、env -i で識別子でない名前の変数を持つ環境を明示して、偽のコマンドを直接起動する
      const r = spawnSync(
        'env',
        ['-i', 'a-b=1', 'PATH=/usr/local/bin:/usr/bin:/bin', join(root, 'stubs', 'node')],
        { env: {}, encoding: 'utf8' },
      );
      expect(r.status).toBe(0);
      const names = envNames().split('\n');
      expect(names).toContain('a-b');
      expect(names).toContain('PATH');
    });
  },
);
