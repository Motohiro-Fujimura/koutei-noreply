#!/usr/bin/env bash
# verify-image.sh の APP_CHECK（コンテナの node で動かす JavaScript）の構文を、docker なしで確かめる（RVF-012）。
# 使い方：bash docker/check-app-check-syntax.sh
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# APP_CHECK='…' の本体だけを取り出して .mjs にし、node --check にかける
sed -n "/^APP_CHECK='/,/^'\$/p" "$dir/verify-image.sh" | sed -e "1s/^APP_CHECK='//" -e '$d' > "$tmp/app-check.mjs"
[ -s "$tmp/app-check.mjs" ] || { echo "APP_CHECK を取り出せない" >&2; exit 1; }
node --check "$tmp/app-check.mjs" && echo "APP_CHECK の構文：合格"
