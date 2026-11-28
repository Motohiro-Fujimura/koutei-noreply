#!/bin/sh
# コンテナイメージの検査（SEC-115・RV6-015・016・023・024・025、SEC-133）。CI の image ジョブと、手元の Docker（Docker Desktop。
# Git Bash から）で、同じ確認を行う。外部への push・資格情報は使わない。
#
# 使い方：
#   docker/verify-image.sh [--build] <イメージ名> <ビルド ID>
#   例（手元）：docker/verify-image.sh --build koutei-local:test local-$(date +%Y%m%d%H%M)
#   例（CI） ：docker build --build-arg "BUILD_ID=$BUILD_ID" -t koutei-ci:test . && docker/verify-image.sh koutei-ci:test "$BUILD_ID"
#   --build を付けると、リポジトリ直下の Dockerfile で、このマシンの向きのイメージをビルドしてから検査する。
#
# 確認の内容：構成（非 root・画面・RDS の CA・ビルド ID・script と cat・エンジンのファイル）、読み取り専用のルート、
# entrypoint の拒否（引数・環境変数・PATH の乗っ取り）、許可した環境変数だけでの起動（docker run -d ＋ docker inspect ＋
# docker rm -f。待ち続けるタスクで止まらない。app・ops・restore は待った後も running であること）、app の HTTP の確認
# （docker exec。/ の CSP・no-cache・build-id、DB なしの /healthz が 503、認証なしの /api/v1/sync が 401。RV6-028）、
# --network none --read-only での prisma と migrate の起動、BUILD_ID の不一致。
# 終了コード：0 すべて合格、1 不合格、2 使い方・Docker の誤り。

# Git Bash（MSYS）が、/app/... のようなコンテナ内のパスを Windows のパスに変換しないようにする
MSYS_NO_PATHCONV=1
MSYS2_ARG_CONV_EXCL='*'
export MSYS_NO_PATHCONV MSYS2_ARG_CONV_EXCL

build=0
if [ "${1:-}" = "--build" ]; then
  build=1
  shift
fi
if [ "$#" -ne 2 ]; then
  echo "使い方：docker/verify-image.sh [--build] <イメージ名> <ビルド ID>" >&2
  exit 2
fi
image=$1
build_id=$2
case "$build_id" in
  *[!A-Za-z0-9._-]* | "" | dev) echo "ビルド ID は 1〜64文字の英数字・._-（dev 以外）" >&2; exit 2 ;;
esac

# root は、Git Bash（MSYS）では docker.exe に渡せる Windows のパス（pwd -W）。それ以外は pwd
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && { pwd -W 2>/dev/null || pwd; }) || exit 2

docker info >/dev/null 2>&1 || { echo "Docker に接続できません（Docker Desktop を起動してください）" >&2; exit 2; }

failures=0
containers=""
cleanup() {
  for c in $containers; do docker rm -f "$c" >/dev/null 2>&1; done
}
trap cleanup EXIT INT TERM

ok() { echo "[合格] $*"; }
ng() { echo "[不合格] $*" >&2; failures=$((failures + 1)); }

if [ "$build" -eq 1 ]; then
  echo "== ビルド：$image（BUILD_ID=$build_id）"
  docker build --build-arg "BUILD_ID=$build_id" --tag "$image" "$root" || { echo "ビルドに失敗しました" >&2; exit 1; }
fi

SEC='--read-only --tmpfs /tmp --user 10001:10001'
DB='postgresql://u:p@127.0.0.1:1/koutei?sslmode=verify-full&connect_timeout=2'
DBM='postgresql://u:p@127.0.0.1:1/koutei?sslmode=require&sslaccept=strict&connect_timeout=2'

echo "== 構成の確認"
# shellcheck disable=SC2016
if docker run --rm --entrypoint /bin/sh -e "EXPECT=$build_id" "$image" -c '
  set -eu
  test "$(id -u)" = 10001 && test "$(id -g)" = 10001
  test -f /app/web/index.html
  grep -q "build-id" /app/web/index.html
  grep -q "${EXPECT}" /app/web/index.html
  test "$(cat /app/build-id)" = "${EXPECT}"
  test -f /etc/ssl/certs/rds-global-bundle.pem
  test -x /app/bin/migrate-entrypoint.sh
  test -x /app/migrate/node_modules/.bin/prisma
  # Prisma のエンジンのファイルが入っていて、実行できること（RV6-025）
  engine=$(find /app/migrate/node_modules -type f -name "schema-engine*" 2>/dev/null | head -n 1)
  test -n "$engine" && test -x "$engine"
  command -v openssl
  command -v pg_dump && command -v aws
  # ECS Exec の記録が使うコマンド（SEC-130 ②）
  command -v script && command -v cat
  test "$NODE_EXTRA_CA_CERTS" = /etc/ssl/certs/rds-global-bundle.pem
  # イメージの ENV に app 専用の名前を置かない（RV6-015）
  test -z "${WEB_DIST_DIR:-}"
  test -x /usr/bin/env && test -x /bin/sed
'; then ok "構成（非 root・画面・ビルド ID・CA・エンジン・script と cat・ENV）"; else ng "構成の確認"; fi

echo "== 読み取り専用のルート（書き込めるのは /tmp だけ）"
# shellcheck disable=SC2086
if docker run --rm $SEC --entrypoint /bin/sh "$image" -c '
  set -eu
  echo ok > /tmp/x
  if echo ng > /app/x 2>/dev/null; then echo "/app に書き込めてしまう"; exit 1; fi
'; then ok "読み取り専用のルート"; else ng "読み取り専用のルート"; fi

echo "== entrypoint の拒否（終了コード 2）"
reject() { # 使い方：reject <説明> <docker run の引数…>
  desc=$1; shift
  # shellcheck disable=SC2086
  docker run --rm $SEC "$@" >/dev/null 2>&1
  code=$?
  if [ "$code" -eq 2 ]; then ok "拒否：$desc"; else ng "拒否されない：$desc（終了コード $code）"; fi
}
for args in "migrate-entrypoint.sh rm" "migrate-entrypoint.sh deploy extra" "purge-entrypoint.sh purge --targets x" \
            "smoke-entrypoint.sh sh" "backup-entrypoint.sh restore" "app-entrypoint.sh --inspect" "ops-entrypoint.sh sh"; do
  # shellcheck disable=SC2086
  reject "引数 $args" --entrypoint /bin/sh "$image" -c "exec /app/bin/$args"
done
reject "環境変数 NODE_OPTIONS（ops）" --entrypoint /app/bin/ops-entrypoint.sh -e NODE_OPTIONS=--require=/x "$image"
# PATH を壊し、NODE_OPTIONS を注入しても拒否される（RV6-023）
reject "PATH の乗っ取り＋NODE_OPTIONS（purge）" --entrypoint /app/bin/purge-entrypoint.sh -e PATH=/nonexistent \
  -e NODE_OPTIONS=--require=/x -e DATABASE_URL="$DB" "$image" purge

echo "== --network none --read-only（SEC-133）：エンジンが入っていて、ネットワークなしでも動く"
# shellcheck disable=SC2086
out=$(docker run --rm --network none $SEC -e HOME=/tmp -e CHECKPOINT_DISABLE=1 \
  --entrypoint /app/migrate/node_modules/.bin/prisma "$image" --version 2>&1)
code=$?
echo "$out" | tail -8
if [ "$code" -eq 0 ] && echo "$out" | grep -qi "schema engine"; then ok "prisma --version（ネットワークなし）"; else ng "prisma --version（終了コード $code）"; fi

echo "== 許可した環境変数だけで起動する（docker run -d ＋ docker inspect ＋ docker rm -f）"
wait_exit() { # 使い方：wait_exit <コンテナ> <秒>。終了していれば 0
  cid=$1; secs=$2; i=0
  while [ "$i" -lt "$secs" ]; do
    [ "$(docker inspect -f '{{.State.Status}}' "$cid" 2>/dev/null)" = "exited" ] && return 0
    sleep 1
    i=$((i + 1))
  done
  return 1
}
# 期待する CSP：@app/shared の CONTENT_SECURITY_POLICY（packages/shared/src/constants.ts の配列を "; " でつないだ値）。
# ソースから読む（node なしの Git Bash・CI のどちらでも動く）。読めなければ空（app の確認が不合格になる）
expected_csp() {
  sed -n '/CONTENT_SECURITY_POLICY_DIRECTIVES = \[/,/\] as const/p' "$root/packages/shared/src/constants.ts" 2>/dev/null \
    | sed -n 's/^[[:space:]]*"\(.*\)",[[:space:]]*$/\1/p' | awk 'NR > 1 { printf "; " } { printf "%s", $0 }'
}

# 期待する利用目的の文：apps/web/src/messages/purpose.ts の PURPOSE_TEXT（画面内の文と purpose.txt の出所の 1 か所）。ソースから読む
expected_purpose() {
  sed -n "/^export const PURPOSE_TEXT =/,/';\$/p" "$root/apps/web/src/messages/purpose.ts" 2>/dev/null \
    | sed -n "s/^[[:space:]]*'\(.*\)';[[:space:]]*\$/\1/p"
}

# app の HTTP の確認（RV6-028 b）。コンテナの中の node で 127.0.0.1:3000 へ。smoke-lib.mjs の checkIndex・checkSyncRequiresAuth を使う
APP_CHECK='
const L = await import("/app/bin/smoke-lib.mjs");
const base = "http://127.0.0.1:3000";
const get = async (p) => {
  const r = await fetch(base + p, { redirect: "manual", signal: AbortSignal.timeout(10000) });
  const headers = {};
  r.headers.forEach((v, k) => { headers[k] = v; });
  return { status: r.status, headers, body: await r.text() };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let index;
for (let i = 0; i < 30 && !index; i += 1) {
  try { index = await get("/"); } catch { await sleep(1000); }
}
if (!index) { console.log("app に接続できない（30秒）"); process.exit(1); }
const problems = [];
const scripts = [];
for (const p of L.extractScriptPaths(index.body).slice(0, 8)) {
  const r = await get(p);
  if (r.status === 200) scripts.push(r.body); else problems.push(p + " の応答が " + r.status);
}
problems.push(...L.checkIndex(index, scripts, process.env.EXPECT_BUILD_ID));
if (index.headers["content-security-policy"] !== process.env.EXPECT_CSP)
  problems.push("CSP が @app/shared の CONTENT_SECURITY_POLICY と違う：" + index.headers["content-security-policy"]);
try {
  const h = await get("/healthz");
  if (h.status !== 503) problems.push("/healthz の応答が " + h.status + "（DB なしでは 503 が必要）");
} catch { problems.push("/healthz に接続できない"); }
try { problems.push(...L.checkSyncRequiresAuth(await get("/api/v1/sync?since=0"))); }
catch { problems.push("/api/v1/sync に接続できない"); }
// 第三者ライセンスの一覧（画面のビルドが dist に出す。SEC-146）：200・text/plain; charset=utf-8・nosniff・no-cache・CSP
try {
  const t = await get("/third-party-notices.txt");
  if (t.status !== 200) problems.push("/third-party-notices.txt の応答が " + t.status);
  else {
    if (t.headers["content-type"] !== "text/plain; charset=utf-8")
      problems.push("/third-party-notices.txt の content-type が text/plain; charset=utf-8 でない：" + t.headers["content-type"]);
    if (t.headers["x-content-type-options"] !== "nosniff")
      problems.push("/third-party-notices.txt に x-content-type-options: nosniff がない：" + t.headers["x-content-type-options"]);
    if (!/no-cache/i.test(t.headers["cache-control"] ?? ""))
      problems.push("/third-party-notices.txt の cache-control に no-cache がない：" + t.headers["cache-control"]);
    if (!t.headers["content-security-policy"])
      problems.push("/third-party-notices.txt に CSP がない");
  }
} catch { problems.push("/third-party-notices.txt に接続できない"); }
// 利用目的（画面のビルドが dist に出す。設計 5.1.1・16章-16）：200・text/plain; charset=utf-8・nosniff・no-cache・CSP・本文に 7.1.2 の文
try {
  const t = await get("/purpose.txt");
  if (t.status !== 200) problems.push("/purpose.txt の応答が " + t.status);
  else {
    if (t.headers["content-type"] !== "text/plain; charset=utf-8")
      problems.push("/purpose.txt の content-type が text/plain; charset=utf-8 でない：" + t.headers["content-type"]);
    if (t.headers["x-content-type-options"] !== "nosniff")
      problems.push("/purpose.txt に x-content-type-options: nosniff がない：" + t.headers["x-content-type-options"]);
    if (!/no-cache/i.test(t.headers["cache-control"] ?? ""))
      problems.push("/purpose.txt の cache-control に no-cache がない：" + t.headers["cache-control"]);
    if (!t.headers["content-security-policy"])
      problems.push("/purpose.txt に CSP がない");
    const expectPurpose = process.env.EXPECT_PURPOSE ?? "";
    // 本文は「見出し・空行・文・改行 1 つ」と完全に一致する（purpose.ts の renderPurposeFile と同じ形）
    if (!expectPurpose || t.body !== "このシステムの利用目的\n\n" + expectPurpose + "\n")
      problems.push("/purpose.txt の本文が「見出し・空行・利用目的の文（7.1.2）・改行」と一致しない");
  }
} catch { problems.push("/purpose.txt に接続できない"); }
for (const p of problems) console.log(p);
process.exit(problems.length === 0 ? 0 : 1);
'
app_http_checks() { # 使い方：app_http_checks <コンテナ>
  csp=$(expected_csp)
  # 読めない・形が変わった（空、default-src で始まらない）のは、CSP の不一致とは別の失敗として知らせる（RV6-034）
  case "$csp" in
    default-src*) ;;
    *) ng "app の HTTP：期待する CSP の値を packages/shared/src/constants.ts から読めない（ファイルの形式が変わった可能性。読めた値：'$csp'）。CSP の不一致ではない。expected_csp の sed を見直す"; return ;;
  esac
  purpose=$(expected_purpose)
  # 取れた値は 1 行・空でない・バックスラッシュを含まない（purpose.ts の書き方の制約。外れたら sed の読み違い）
  case "$purpose" in
    "" | *"
"* | *'\'*)
      ng "app の HTTP：期待する利用目的の文を apps/web/src/messages/purpose.ts から正しく読めない（空・複数行・バックスラッシュを含む。PURPOSE_TEXT の書き方の制約が破られた可能性。expected_purpose の sed を見直す）"; return ;;
  esac
  if out=$(docker exec -e "EXPECT_BUILD_ID=$build_id" -e "EXPECT_CSP=$csp" -e "EXPECT_PURPOSE=$purpose" "$1" node --input-type=module -e "$APP_CHECK" 2>&1); then
    ok "app の HTTP：/ は 200・CSP が共有の定数と同じ・no-cache・build-id が一致、/healthz は DB なしで 503、認証なしの /api/v1/sync は 401、/third-party-notices.txt と /purpose.txt は 200・text/plain・nosniff・no-cache・CSP（purpose.txt は本文に 7.1.2 の文）"
  else
    ng "app の HTTP の確認：$out"
  fi
}

# 使い方：start <名前> <期待> <docker run の引数…>
#   exit1   ＝120秒以内に終了コード 1 で終わる
#   running ＝10秒待った後も running（ops・restore・app。早く終了したら終了コードに関わらず不合格。RV6-028 a）
#   smoke   ＝10秒待った後も running（接続できない間は最大1分再試行する）、または接続できず終了コード 1 で終わった
start() {
  name=$1; expect=$2; shift 2
  # shellcheck disable=SC2086
  cid=$(docker run -d --init $SEC "$@") || { ng "$name：起動できない"; return; }
  containers="$containers $cid"
  if [ "$expect" = "exit1" ]; then
    wait_exit "$cid" 120 || { ng "$name：120秒以内に終了しない"; return; }
  else
    wait_exit "$cid" 10
  fi
  status=$(docker inspect -f '{{.State.Status}}' "$cid")
  code=$(docker inspect -f '{{.State.ExitCode}}' "$cid")
  logs=$(docker logs "$cid" 2>&1 | tail -5)
  if echo "$logs" | grep -q '^entrypoint:'; then ng "$name：entrypoint の検査で拒否された：$logs"; docker rm -f "$cid" >/dev/null 2>&1; return; fi
  case "$expect" in
    exit1)
      if [ "$code" -eq 1 ]; then ok "$name：検査を通り、接続できず終了コード 1"; else ng "$name：終了コード $code（期待 1）：$logs"; fi ;;
    smoke)
      if [ "$status" = "running" ]; then ok "$name：起動し、待った後も動いている（再試行中）"
      elif [ "$status" = "exited" ] && [ "$code" -eq 1 ]; then ok "$name：検査を通り、接続できず終了コード 1"
      else ng "$name：$status 終了コード $code：$logs"; fi ;;
    *)
      if [ "$status" = "running" ]; then ok "$name：起動し、待った後も running"; else ng "$name：$status 終了コード $code（running が必要）：$logs"; fi ;;
  esac
  if [ "$name" = "app" ] && [ "$status" = "running" ]; then app_http_checks "$cid"; fi
  docker rm -f "$cid" >/dev/null 2>&1
}
start migrate exit1 --network none --entrypoint /app/bin/migrate-entrypoint.sh -e MIGRATION_DATABASE_URL="$DBM" "$image" deploy
start purge exit1 --network none --entrypoint /app/bin/purge-entrypoint.sh -e DATABASE_URL="$DB" -e LOG_LEVEL=info "$image" purge --hourly
start backup exit1 --network none --entrypoint /app/bin/backup-entrypoint.sh -e BACKUP_S3_BUCKET=koutei-ci-bucket \
  -e BACKUP_S3_REGION=ap-northeast-3 -e BACKUP_DATABASE_URL="$DB" "$image" backup
start ops running --entrypoint /app/bin/ops-entrypoint.sh -e OPS_DATABASE_URL='postgresql://app_ops@127.0.0.1:1/koutei?sslmode=verify-full' "$image"
start restore running --entrypoint /app/bin/restore-entrypoint.sh "$image"
start smoke smoke --entrypoint /app/bin/smoke-entrypoint.sh -e SMOKE_BASE_URL=https://127.0.0.1:1 -e BUILD_ID="$build_id" "$image" run
# 形式の正しい（検査用の）鍵を渡し、アプリの設定の検査を通して起動させる（DB に接続できなくても起動する）
start app running -e PWNED_PASSWORDS_ENABLED=true -e PORT=3000 -e BUILD_ID="$build_id" -e WEB_DIST_DIR=/app/web -e DATABASE_URL="$DB" \
  -e LOGIN_KEY_HMAC_KEY=MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY= -e ENROLL_CODE_HMAC_KEY=ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA= -e TOTP_ENCRYPTION_KEYS=1:MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY= "$image"

echo "== BUILD_ID の不一致（RV6-018）"
reject "app：BUILD_ID がイメージのビルド ID と違う" -e BUILD_ID=other-build -e WEB_DIST_DIR=/app/web -e DATABASE_URL="$DB" \
  -e LOGIN_KEY_HMAC_KEY=MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY= -e ENROLL_CODE_HMAC_KEY=ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA= -e TOTP_ENCRYPTION_KEYS=1:MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY= "$image"

echo
if [ "$failures" -eq 0 ]; then
  echo "すべて合格（$image）"
  exit 0
fi
echo "不合格：$failures 件" >&2
exit 1
