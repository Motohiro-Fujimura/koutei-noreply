#!/bin/sh
# smoke：スモークテスト（テスト用リスナー 8443 へ HTTPS）。引数は `run` だけ。秘密は持たない。
# 起動するのは CDK が作る Step Functions だけ（ADR-010 追記案 F）。BUILD_ID は期待するビルド ID（jobsBuildId）。
# 自分の場所は、外部コマンドを使わずに求める（PATH を固定する前に dirname などを呼ばない。RV6-023）
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
here=$(CDPATH= cd -- "$here" && pwd) || exit 2
. "$here/lib.sh"

[ "$#" -eq 1 ] && [ "$1" = "run" ] || die "使い方：smoke-entrypoint.sh run（それ以外の引数は拒否します）"
require_env_names "NODE_ENV SMOKE_BASE_URL BUILD_ID"
require_nonempty SMOKE_BASE_URL BUILD_ID

exec node "$here/smoke.mjs"
