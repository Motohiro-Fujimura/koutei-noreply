-- DB ロールとデータベースの作成（開発・CI 用。スーパーユーザーで実行する）
-- 詳細設計_データ 2.5・2.11（DES-048・DES-049）。何度実行しても同じ結果になる。
--
-- 実行方法：scripts/db-setup-dev.ps1（パスワードを生成して環境変数で渡す）。
-- パスワードは psql の変数ではなく環境変数で受け取る（コマンドラインに出さないため）。
--   OWNER_PW  app_owner のパスワード
--   USER_PW   app_user のパスワード
--   DB_NAMES  作成するデータベース名をカンマ区切りで（例：koutei_dev,koutei_dev_shadow,koutei_test）
--
-- 本番・stg では、同じロール構成を基盤の手順（CDK・運用手順）で作る。違い：
--   ・パスワードは Secrets Manager で管理し、app_ops・app_bootstrap は rds_iam だけでログインする。
--   ・app_owner への app_ops・app_bootstrap・app_backup のメンバー付与（下）は開発用で、本番では行わない。

\set ON_ERROR_STOP on
\getenv owner_pw OWNER_PW
\getenv user_pw USER_PW
\getenv db_names DB_NAMES

-- 1) ログインするロール（パスワードは再実行のたびに更新する）
SELECT format('CREATE ROLE app_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') \gexec
SELECT format('ALTER ROLE app_owner LOGIN PASSWORD %L', :'owner_pw') \gexec

SELECT format('CREATE ROLE app_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') \gexec
SELECT format('ALTER ROLE app_user LOGIN PASSWORD %L', :'user_pw') \gexec

-- 2) ログインしないロール（関数の所有者・運用・バックアップ）。開発では NOLOGIN とする。
SELECT format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE', r)
  FROM unnest(ARRAY['app_purge', 'app_backup', 'app_ops', 'app_bootstrap']) AS r
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec

-- 3) 読み取りのみのバックアップ用ロール
GRANT pg_read_all_data TO app_backup;

-- 4) app_owner が、関数の所有者の付け替え（ALTER FUNCTION ... OWNER TO app_purge）と、
--    開発でのロールの切り替え試験（SET ROLE）をできるようにする。継承はしない（権限は SET ROLE したときだけ）。
--    app_user を app_purge のメンバーにしない（SEC-011）。
GRANT app_purge, app_ops, app_bootstrap, app_backup TO app_owner WITH INHERIT FALSE, SET TRUE;

-- 5) 実行時のアプリのロールの設定：トランザクション中の無通信を10秒で切る（ADR-005、SEC-002）
ALTER ROLE app_user SET idle_in_transaction_session_timeout = '10s';

-- 6) データベース（UTF8・UTC・read committed）。所有者は app_owner。
SELECT format('CREATE DATABASE %I OWNER app_owner ENCODING ''UTF8'' TEMPLATE template0 LC_COLLATE ''C'' LC_CTYPE ''C''', d)
  FROM unnest(string_to_array(:'db_names', ',')) AS d
  WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = d) \gexec
SELECT format('ALTER DATABASE %I SET timezone = ''UTC''', d)
  FROM unnest(string_to_array(:'db_names', ',')) AS d \gexec
SELECT format('ALTER DATABASE %I SET default_transaction_isolation = ''read committed''', d)
  FROM unnest(string_to_array(:'db_names', ',')) AS d \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', d)
  FROM unnest(string_to_array(:'db_names', ',')) AS d \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO app_user, app_backup, app_ops, app_bootstrap, app_purge', d)
  FROM unnest(string_to_array(:'db_names', ',')) AS d \gexec
