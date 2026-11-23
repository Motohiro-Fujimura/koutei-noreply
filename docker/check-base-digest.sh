#!/bin/sh
# 基底イメージのダイジェストが古くなっていないかの確認（RV7-026・SEC-149。毎週の CI と手元の両方で流す）。
#   sh docker/check-base-digest.sh
# Dockerfile の ARG NODE_IMAGE（タグ＋ダイジェスト）を読み、同じタグの今の index のダイジェストと比べる。
# 終了コード：0 ＝ 一致、1 ＝ 違う（Node 本体の修正が入っていない可能性。上げる手順は docs/09_release/環境構成.md 3章）、
#            2 ＝ 読めない・形が違う・確認できない（ネットワーク・docker の問題）。読むだけで、何も取得・変更しない。
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
ref="$(sed -n 's/^ARG NODE_IMAGE=//p' "$root/Dockerfile")"
# 形の検査（ci.yml のリリースのビルドと同じ。16進64文字だけを許す。SEC-150）
if ! printf '%s\n' "$ref" | grep -Eq '^node:[^@]+@sha256:[0-9a-f]{64}$'; then
  echo "Dockerfile の ARG NODE_IMAGE が、タグ＋ダイジェストの形でない：'${ref}'" >&2
  exit 2
fi
tag="${ref%%@*}"
pinned="${ref##*@}"
out="$(docker buildx imagetools inspect "$tag" 2>&1)" || { echo "docker buildx imagetools inspect $tag に失敗：$out" >&2; exit 2; }
current="$(printf '%s\n' "$out" | sed -n 's/^Digest:[[:space:]]*//p' | head -n 1)"
if ! printf '%s\n' "$current" | grep -Eq '^sha256:[0-9a-f]{64}$'; then
  echo "今のダイジェストを読めない：'${current}'" >&2
  exit 2
fi
if ! printf '%s\n' "$out" | grep -q 'application/vnd.oci.image.index'; then
  echo "$tag は image index ではない（マルチアーキテクチャでない）" >&2
  exit 2
fi
echo "Dockerfile：${pinned}"
echo "今の ${tag}：${current}"
if [ "$pinned" = "$current" ]; then
  echo "一致（古くなっていない）"
  exit 0
fi
echo "違う：${tag} の index が更新されている。Dockerfile の ARG NODE_IMAGE の @sha256: 以降を ${current} に上げる（docs/09_release/環境構成.md 3章）" >&2
exit 1
