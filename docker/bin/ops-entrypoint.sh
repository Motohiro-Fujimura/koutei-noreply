#!/bin/sh
# ops：運用担当者が ECS Exec で入るための入れ物。何も実行せず待つ。引数なし。シークレットは持たない（SEC-024・029）。
# Exec のセッションは別のプロセスで、このスクリプトの検査の対象ではない。接続先（OPS_DATABASE_URL）だけを環境変数で渡す。
# 自分の場所は、外部コマンドを使わずに求める（PATH を固定する前に dirname などを呼ばない。RV6-023）
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
here=$(CDPATH= cd -- "$here" && pwd) || exit 2
. "$here/lib.sh"

no_args "$#"
require_env_names "NODE_ENV OPS_DATABASE_URL"

exec sleep infinity
