#!/bin/sh
# ビルド ID の形式の検査（Dockerfile の3か所が共通で使う。RV6-038）。
#   sh check-build-id.sh <BUILD_ID> [release]
# - 通常：1〜64文字の英数字・._- で、dev 以外。
# - release（REQUIRE_PINNED_BASE=true のとき）：さらに 12〜64文字で、末尾が7桁以上の小文字の16進。
#   infra/cdk/lib/config.ts の BUILD_ID_RE と同じ判定（試験 infra/cdk/test/config.test.ts が一致を確かめる）。
# 文字の判定は case のパターンで行うため、改行を含む値（行ごとに判定する grep なら通ってしまう）は許可しない文字として拒否される。
LC_ALL=C
export LC_ALL
id="$1"
mode="${2:-}"
case "$id" in
  '' | *[!A-Za-z0-9._-]*) exit 1 ;;
esac
[ "${#id}" -le 64 ] || exit 1
[ "$id" != "dev" ] || exit 1
if [ "$mode" = "release" ]; then
  [ "${#id}" -ge 12 ] || exit 1
  case "$id" in
    *[0123456789abcdef][0123456789abcdef][0123456789abcdef][0123456789abcdef][0123456789abcdef][0123456789abcdef][0123456789abcdef]) ;;
    *) exit 1 ;;
  esac
fi
exit 0
