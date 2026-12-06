# syntax=docker/dockerfile:1.7
#
# アプリ（API ＋ 画面）と一時タスク（migrate・smoke・purge・backup・ops・restore）の共通イメージ（ADR-001・006・010）。
# - 多段ビルド。実行用のイメージにはソース・開発用の依存・ビルドの道具を入れない。
# - 非 root（UID/GID 10001。infra/cdk/lib/jobs.ts の CONTAINER_USER と同じ）。読み取り専用のルートで動く（書き込みは /tmp だけ）。
# - 画面（apps/web の dist）を /app/web に入れ、API が配信する。配信元は環境変数 WEB_DIST_DIR を **app のタスク定義だけ**が
#   渡す（イメージの ENV には置かない。置くと app 以外の entrypoint が拒否して起動しない。RV6-015）。
# - RDS の CA の束を入れ、NODE_EXTRA_CA_CERTS で Node の TLS 検証に使う（RV6-010）。
# - ファミリーごとの entrypoint は docker/bin/*.sh（許可した引数・環境変数だけを受け付ける）。
#   イメージの ENV に置くのは、すべての entrypoint が許可している名前だけ（NODE_ENV・NODE_EXTRA_CA_CERTS）。
#   試験（infra/cdk/test/entrypoints.test.ts）が、この ENV とタスク定義の環境変数を合わせて起動できることを確かめる。
#
# ビルド（ARM64 の Fargate 用。ビルド ID は必須で、画面と API に同じ値を渡す。外部への push はここでは行わない）：
#   docker build --platform linux/arm64 --build-arg BUILD_ID=<値> -t koutei:<値> .
# 基底イメージは、下の ARG NODE_IMAGE の既定値（タグ＋ダイジェスト）が**唯一の正本**（SEC-143）。CI のリリースのビルドは、
# この行から値を読む（.github/workflows/ci.yml）。上げるときはこの1行だけを直す（手順は docs/09_release/環境構成.md）。
# **リリースのビルド**は、REQUIRE_PINNED_BASE=true を渡し、基底イメージがダイジェストで固定されていなければ止める（SEC-127）：
#   --build-arg REQUIRE_PINNED_BASE=true
# （NODE_IMAGE を上書きする場合も @sha256: が要る。手元の開発で別の版を試すときは、タグだけの値を渡してよい）
# RDS の CA の束は、取得元の SHA-256 を --build-arg RDS_CA_SHA256=<値> で渡すと照合する（未指定は指紋を表示するだけ）。
# apk の更新（`apk upgrade`）は、基底イメージを固定しても、ビルドの時点の最新の修正を取り込む（再現性より修正の取り込みを優先。RV6-022）。

# ダイジェストは、amd64 と arm64 を含むマルチアーキテクチャの index のもの（確認方法は docs/09_release/環境構成.md）
ARG NODE_IMAGE=node:24-alpine3.24@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

# ---- RDS の CA の束 ----
FROM ${NODE_IMAGE} AS rds-ca
ARG NODE_IMAGE
ARG REQUIRE_PINNED_BASE=false
ARG RDS_CA_URL=https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
ARG RDS_CA_SHA256=
# リリースのビルドでは、基底イメージが @sha256: で固定されていなければ止める（SEC-127 ②）
RUN case "${NODE_IMAGE}" in \
      *@sha256:*) ;; \
      *) if [ "${REQUIRE_PINNED_BASE}" = "true" ]; then echo "NODE_IMAGE を @sha256: で固定してください（リリースのビルド）" >&2; exit 1; fi ;; \
    esac
RUN apk add --no-cache curl openssl \
 && curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 --output /rds-ca.pem "${RDS_CA_URL}" \
 && [ "$(grep -c 'BEGIN CERTIFICATE' /rds-ca.pem)" -ge 10 ] \
 && openssl crl2pkcs7 -nocrl -certfile /rds-ca.pem | openssl pkcs7 -print_certs -noout >/dev/null \
 && actual="$(sha256sum /rds-ca.pem | cut -d' ' -f1)" \
 && echo "RDS CA bundle sha256: ${actual}" \
 && if [ -n "${RDS_CA_SHA256}" ]; then [ "${actual}" = "${RDS_CA_SHA256}" ] || { echo "RDS CA bundle sha256 mismatch" >&2; exit 1; }; fi

# ---- ビルド（API・画面） ----
FROM ${NODE_IMAGE} AS build
RUN corepack enable
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile --filter "@app/api..." --filter "@app/web..."
# ビルド ID：画面（VITE_BUILD_ID）と API（実行時の BUILD_ID）で同じ値にする。未指定・dev・不正な文字（改行を含む）は止める。
# 検査は docker/check-build-id.sh に1つにまとめている（ここ・リリースのビルド・実行用の3か所が共通。RV6-038）。
ARG BUILD_ID
RUN sh docker/check-build-id.sh "${BUILD_ID}" \
 || { echo "BUILD_ID（1〜64文字の英数字・._-、dev 以外）を --build-arg で渡してください" >&2; exit 1; }
# リリースのビルド（REQUIRE_PINNED_BASE=true）では、12〜64文字で末尾が7桁以上の小文字の16進（コミットのハッシュ。例：ci-<SHA>）に限る。
# 短い・ありふれた値は、画面の JS の中の依存の版の文字列と偶然一致し、smoke が取り違えを見逃すため（RV6-032）。
# infra/cdk/lib/config.ts の BUILD_ID_RE と同じ形式。手元の開発用のビルドは 1〜64文字のままでよい。
ARG REQUIRE_PINNED_BASE=false
RUN if [ "${REQUIRE_PINNED_BASE}" = "true" ]; then \
      sh docker/check-build-id.sh "${BUILD_ID}" release \
      || { echo "リリースのビルドの BUILD_ID は、12〜64文字で末尾が7桁以上の小文字の16進（コミットのハッシュ。例：ci-<SHA>）にしてください" >&2; exit 1; }; \
    fi
RUN pnpm --filter @app/api build
RUN VITE_BUILD_ID="${BUILD_ID}" pnpm --filter @app/web build
# 本番の依存だけ（@fastify/static などバンドルされない外部依存を含む）
RUN pnpm --filter @app/api deploy --prod --legacy /out/api

# ---- マイグレーションの道具（prisma の CLI とその依存だけ。ロックファイルの版・整合性で入れる。RV6-021・SEC-127 ①） ----
# apps/api の devDependencies の prisma を、pnpm-lock.yaml のとおりに入れる（lifecycle のスクリプトは走らせない）。
# 開発用の依存の全体が入るため、prisma から辿れない依存は、実行用のイメージへ渡す前に取り除く（docker/prune-pnpm-store.mjs）。
FROM build AS migrate-tools
# 実行用のイメージと同じく OpenSSL を入れる（Prisma のエンジンは、OpenSSL の版で取得するファイルが変わる。版の食い違いを避ける。RV6-025）
RUN apk add --no-cache openssl
RUN pnpm --filter @app/api deploy --legacy --ignore-scripts /migrate
WORKDIR /migrate
# --ignore-scripts のため、エンジンはここで取得する（初回の実行で、Prisma の配布元から取得。ビルドが外部に依存する点は、
# ADR-006 の残るリスク）。取得できない・実行できるファイルがなければビルドが止まる。実行時の確認は docker/verify-image.sh
# pnpm deploy は、依存の実行ファイルの .bin のリンクを作らないため、prisma のリンクを自分で作る（build/index.js が bin）
RUN mkdir -p node_modules/.bin && ln -sf ../prisma/build/index.js node_modules/.bin/prisma && chmod +x node_modules/prisma/build/index.js
RUN ./node_modules/.bin/prisma --version
COPY docker/prune-pnpm-store.mjs /tmp/prune-pnpm-store.mjs
RUN node /tmp/prune-pnpm-store.mjs /migrate/node_modules prisma \
 && ./node_modules/.bin/prisma --version | tee /dev/stderr | grep -qi "schema engine"  && engine="$(find /migrate/node_modules -type f -name 'schema-engine*' | head -n 1)" && test -n "$engine" && test -x "$engine"
RUN rm -rf ./prisma/seed

# ---- 実行用 ----
FROM ${NODE_IMAGE} AS runtime
# script は ECS Exec の記録（ログの取得）が使う。cat は busybox（SEC-130 ②）。aws-cli は backup・restore が S3 の操作に使う
RUN apk upgrade --no-cache \
 && apk add --no-cache postgresql17-client aws-cli util-linux-misc openssl ca-certificates \
 && addgroup -g 10001 app \
 && adduser -D -H -u 10001 -G app -s /sbin/nologin app
WORKDIR /app
COPY --from=build /out/api/node_modules ./node_modules
COPY --from=build /src/apps/api/dist ./dist
COPY --from=build /src/apps/web/dist ./web
COPY --from=migrate-tools /migrate/node_modules ./migrate/node_modules
COPY --from=migrate-tools /migrate/prisma ./migrate/prisma
COPY --from=migrate-tools /migrate/prisma.config.ts ./migrate/prisma.config.ts
COPY docker/bin ./bin
COPY --from=rds-ca /rds-ca.pem /etc/ssl/certs/rds-global-bundle.pem
# 画面に埋め込んだビルド ID。app-entrypoint が、タスク定義の BUILD_ID と同じかを起動時に確かめる（RV6-018）
ARG BUILD_ID
# 検査のスクリプトは bind マウントで使い、実行用のイメージの層に残さない（SEC-144。syntax 1.7 以上が必要）
RUN --mount=type=bind,source=docker/check-build-id.sh,target=/tmp/check-build-id.sh \
    sh /tmp/check-build-id.sh "${BUILD_ID}" && printf '%s' "${BUILD_ID}" > /app/build-id
# prisma（migrate）用：OS の CA の束に RDS の CA を足した束
RUN cat /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/rds-global-bundle.pem > /etc/ssl/certs/ca-bundle-with-rds.pem \
 && chmod 0644 /etc/ssl/certs/rds-global-bundle.pem /etc/ssl/certs/ca-bundle-with-rds.pem /app/build-id \
 && chmod 0755 /app/bin/*.sh \
 && chmod 0644 /app/bin/*.mjs /app/bin/lib.sh \
 && test -f /app/web/index.html

# ENV は、すべての entrypoint が許可している名前だけ。WEB_DIST_DIR は app のタスク定義が渡す（RV6-015）
ENV NODE_ENV=production \
    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/rds-global-bundle.pem

# 所有者は root のまま（アプリは何も書き換えられない）。書き込みが要るのは /tmp（ECS のボリューム）だけ。
USER 10001:10001
EXPOSE 3000
ENTRYPOINT ["/app/bin/app-entrypoint.sh"]
