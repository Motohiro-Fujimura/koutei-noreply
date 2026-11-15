-- 0004_security：DB ロールの権限と、監査ログの保護（詳細設計_データ 2.11・DES-049）
--
-- ロールそのものの作成（LOGIN・パスワード・rds_iam・pg_read_all_data・ALTER ROLE ... SET）は
-- 基盤の手順で行う（開発：scripts/db-setup-dev.ps1 と scripts/db/roles.sql、
-- 本番・stg：CDK／運用手順。設計 2.5 の 0004 の注記）。ここでは権限の付与だけを行う。
-- このマイグレーションは app_owner（DDL の権限を持つ専用ロール）が実行する。

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_user', 'app_purge', 'app_backup', 'app_ops', 'app_bootstrap'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      RAISE EXCEPTION 'ロール % がありません。先に基盤の手順（scripts/db/roles.sql）でロールを作成してください', r;
    END IF;
  END LOOP;
END
$$;

-- スキーマ：PUBLIC に何も与えず、必要なロールにだけ USAGE を与える（CREATE は誰にも与えない）。
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_user, app_purge, app_backup, app_ops, app_bootstrap;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
-- 今後 app_owner が作る関数にも、PUBLIC の EXECUTE を付けない（SEC-043）。後続のマイグレーションで
-- REVOKE を書き忘れても、アプリの侵害から呼べる関数が増えない。IN SCHEMA を付けない形でないと、
-- 組み込みの既定（PUBLIC の EXECUTE）は取り消せない。
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- app_user（実行時のアプリ）：業務の表は SELECT・INSERT・UPDATE。DDL 不可。
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON
  "users", "sessions", "login_throttles", "categories", "projects", "project_members",
  "processes", "statuses", "settings", "notices", "tasks", "csv_imports", "csv_import_rows"
  TO app_user;
-- DELETE は物理削除する表だけ（論理削除の表は、誤った物理削除を DB でも防ぐ）。
GRANT DELETE ON "sessions", "login_throttles", "csv_imports", "csv_import_rows", "notices" TO app_user;
-- 追記専用の表：SELECT・INSERT のみ。UPDATE・DELETE・TRUNCATE は取り消す（NFR-012）。
GRANT SELECT, INSERT ON "change_histories", "audit_logs" TO app_user;
REVOKE UPDATE, DELETE, TRUNCATE ON "change_histories", "audit_logs" FROM app_user;
-- 変更番号・匿名化番号の採番（トリガーは呼び出した利用者の権限で nextval する）。
GRANT USAGE ON SEQUENCE "change_seq", "anonymize_seq" TO app_user;
-- 変更番号の取得関数。
GRANT EXECUTE ON FUNCTION current_change_no() TO app_user;

-- ---------------------------------------------------------------------------
-- 監査ログの発生日時は DB の時刻に固定する（SEC-012）。アプリが過去の日時を入れられない。
-- ---------------------------------------------------------------------------
CREATE FUNCTION audit_logs_force_occurred_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.occurred_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER "trg_audit_logs_occurred_at"
  BEFORE INSERT ON "audit_logs" FOR EACH ROW EXECUTE FUNCTION audit_logs_force_occurred_at();
REVOKE ALL ON FUNCTION audit_logs_force_occurred_at() FROM PUBLIC;

-- 変更履歴の発生日時も DB の時刻に固定する（SEC-040）。過去の日付の偽の履歴を差し込めず、
-- 5年超の削除関数ですぐ消す、という経路も作れない。actor_id の照合は行わない（残るリスクとして記録。設計 2.11）。
CREATE TRIGGER "trg_change_histories_occurred_at"
  BEFORE INSERT ON "change_histories" FOR EACH ROW EXECUTE FUNCTION audit_logs_force_occurred_at();

-- ---------------------------------------------------------------------------
-- app_purge（保持期間を過ぎたログの削除関数の所有者。NOLOGIN）
-- 最小の権限：audit_logs・change_histories の SELECT・DELETE のみ。CREATE 権限は持たない（SEC-011）。
-- ---------------------------------------------------------------------------
GRANT SELECT, DELETE ON "audit_logs", "change_histories" TO app_purge;

-- 保持期間は関数の中に固定する（引数で期間を渡せない）。batch_size は 1〜50,000（SEC-011）。
-- SECURITY DEFINER の関数は search_path を pg_catalog, pg_temp に固定し、表名を public. で修飾する
-- （一時表による差し替えを防ぐ）。
CREATE FUNCTION purge_expired_audit_logs(batch_size integer DEFAULT 10000) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE n integer;
BEGIN
  IF batch_size IS NULL OR batch_size < 1 OR batch_size > 50000 THEN
    RAISE EXCEPTION 'batch_size は 1〜50000 で指定してください';
  END IF;
  DELETE FROM public.audit_logs WHERE id IN (
    SELECT id FROM public.audit_logs
    WHERE occurred_at < now() - interval '1 year' ORDER BY id LIMIT batch_size);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

CREATE FUNCTION purge_expired_change_histories(batch_size integer DEFAULT 10000) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE n integer;
BEGIN
  IF batch_size IS NULL OR batch_size < 1 OR batch_size > 50000 THEN
    RAISE EXCEPTION 'batch_size は 1〜50000 で指定してください';
  END IF;
  DELETE FROM public.change_histories WHERE id IN (
    SELECT id FROM public.change_histories
    WHERE occurred_at < now() - interval '5 years' ORDER BY id LIMIT batch_size);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- EXECUTE の付与は、所有者の付け替えより前に行う（付け替え後は app_owner が所有者でなくなり、
-- GRANT・REVOKE が効かなくなる）。付け替えで、所有者の分の権限は新しい所有者に引き継がれる。
REVOKE ALL ON FUNCTION purge_expired_audit_logs(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION purge_expired_change_histories(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_expired_audit_logs(integer) TO app_user;
GRANT EXECUTE ON FUNCTION purge_expired_change_histories(integer) TO app_user;

-- 所有者の付け替えには、新しい所有者がスキーマの CREATE 権限を持つ必要がある。
-- 付け替えの間だけ与え、すぐに取り消す。
GRANT CREATE ON SCHEMA public TO app_purge;
ALTER FUNCTION purge_expired_audit_logs(integer) OWNER TO app_purge;
ALTER FUNCTION purge_expired_change_histories(integer) OWNER TO app_purge;
REVOKE CREATE ON SCHEMA public FROM app_purge;

-- ---------------------------------------------------------------------------
-- app_backup（夜間の論理バックアップ）：読み取りのみ。pg_read_all_data の付与は roles.sql。
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- app_ops（運用担当者）：専用関数の EXECUTE と、確認のための SELECT だけ（SEC-009）。
-- 表の INSERT・UPDATE・DELETE は与えない。秘密の列（password_hash・totp_*・登録コード）、
-- セッション、ログイン試行、取り込みの一時データは読ませない。
-- ---------------------------------------------------------------------------
GRANT SELECT (
  "id", "login_id", "display_name", "role", "is_active", "must_change_password",
  "initial_password_expires_at", "password_changed_at", "totp_enrolled_at",
  "mfa_enroll_code_expires_at", "anonymized_at", "version", "change_no", "created_at", "updated_at"
) ON "users" TO app_ops;
GRANT SELECT ON
  "categories", "projects", "project_members", "processes", "statuses", "settings", "notices",
  "tasks", "change_histories", "audit_logs"
  TO app_ops;

-- ---------------------------------------------------------------------------
-- ops_create_first_admin：最初の管理者の作成（ADR-003、設計 2.5）
-- 有効な管理者が1人もいないときだけ動く。実行できるのは app_bootstrap（IAM データベース認証）だけ。
-- app_ops には付けない（日常の運用の担当者が承認の経路を通らずに管理者を作れないようにする。SEC-042）。
-- パスワードのハッシュ（Argon2id）と登録コードの HMAC は、呼び出し側の CLI が作って渡す
-- （HMAC の鍵は Secrets Manager にあり、DB は持たないため。実装メモ 5章の差異）。
-- 所有者は app_owner（表の所有者）。関数の本体が固定のため、呼べる範囲はこの処理に限られる。
-- ---------------------------------------------------------------------------
CREATE FUNCTION ops_create_first_admin(
  p_login_id text,
  p_display_name text,
  p_password_hash text,
  p_enroll_code_hash bytea
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  new_id uuid;
  name_n text := btrim(normalize(p_display_name, NFKC));
BEGIN
  -- 書き込みの直列化のキー（共有パッケージの WRITE_LOCK_KEY と同じ値）。
  PERFORM pg_advisory_xact_lock(7345001);

  IF EXISTS (SELECT 1 FROM public.users WHERE role = 'admin' AND is_active) THEN
    RAISE EXCEPTION '有効な管理者がすでにいるため、最初の管理者は作成できません'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- 表示名の規則（DES-050 (9)）：NFKC・前後の空白を除いて 1〜50 文字、予約の接頭辞は不可。
  IF name_n IS NULL OR char_length(name_n) NOT BETWEEN 1 AND 50 OR name_n LIKE '匿名化済み-%' THEN
    RAISE EXCEPTION '表示名が規則（1〜50 文字、匿名化済み- で始まらない）に合いません';
  END IF;
  IF p_password_hash IS NULL OR p_password_hash NOT LIKE '$argon2id$%' THEN
    RAISE EXCEPTION 'パスワードのハッシュは Argon2id の形式で渡してください';
  END IF;
  IF p_enroll_code_hash IS NULL OR octet_length(p_enroll_code_hash) <> 32 THEN
    RAISE EXCEPTION '登録コードの HMAC-SHA256（32 バイト）を渡してください';
  END IF;

  INSERT INTO public.users (
    login_id, display_name, role, password_hash, must_change_password,
    initial_password_expires_at, mfa_enroll_code_hash, mfa_enroll_code_expires_at
  ) VALUES (
    lower(p_login_id), name_n, 'admin', p_password_hash, true,
    now() + interval '72 hours', p_enroll_code_hash, now() + interval '24 hours'
  ) RETURNING id INTO new_id;

  -- 監査ログ（NFR-012）。秘密の値は記録しない。
  INSERT INTO public.audit_logs (action, target_type, target_id, result, detail)
  VALUES
    ('user.bootstrap', 'user', new_id::text, 'success', '{}'::jsonb),
    ('ops.create_first_admin', 'user', new_id::text, 'success',
     jsonb_build_object('executedBy', session_user));
  RETURN new_id;
END
$$;

REVOKE ALL ON FUNCTION ops_create_first_admin(text, text, text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_create_first_admin(text, text, text, bytea) TO app_bootstrap;

-- ---------------------------------------------------------------------------
-- 主キー（id）の変更を拒否する（SEC-039）。外部キーの参照の動作（ON UPDATE）は RESTRICT だが、
-- 参照されていない行の id をアプリが書き換えて、外部キーのない論理参照（audit_logs.target_id・
-- change_histories.entity_id・CloudWatch への写し）との対応を切れないようにする。
-- 列単位の GRANT（id だけ除く）より、表を足したときの付け忘れが起きにくいトリガーにした。
-- ---------------------------------------------------------------------------
CREATE FUNCTION forbid_id_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION '主キー（id）は変更できません' USING ERRCODE = 'insufficient_privilege';
END
$$;
REVOKE ALL ON FUNCTION forbid_id_update() FROM PUBLIC;

CREATE TRIGGER "trg_users_forbid_id_update" BEFORE UPDATE OF "id" ON "users" FOR EACH ROW WHEN (OLD."id" IS DISTINCT FROM NEW."id") EXECUTE FUNCTION forbid_id_update();
CREATE TRIGGER "trg_categories_forbid_id_update" BEFORE UPDATE OF "id" ON "categories" FOR EACH ROW WHEN (OLD."id" IS DISTINCT FROM NEW."id") EXECUTE FUNCTION forbid_id_update();
CREATE TRIGGER "trg_projects_forbid_id_update" BEFORE UPDATE OF "id" ON "projects" FOR EACH ROW WHEN (OLD."id" IS DISTINCT FROM NEW."id") EXECUTE FUNCTION forbid_id_update();
CREATE TRIGGER "trg_processes_forbid_id_update" BEFORE UPDATE OF "id" ON "processes" FOR EACH ROW WHEN (OLD."id" IS DISTINCT FROM NEW."id") EXECUTE FUNCTION forbid_id_update();
CREATE TRIGGER "trg_statuses_forbid_id_update" BEFORE UPDATE OF "id" ON "statuses" FOR EACH ROW WHEN (OLD."id" IS DISTINCT FROM NEW."id") EXECUTE FUNCTION forbid_id_update();
CREATE TRIGGER "trg_notices_forbid_id_update" BEFORE UPDATE OF "id" ON "notices" FOR EACH ROW WHEN (OLD."id" IS DISTINCT FROM NEW."id") EXECUTE FUNCTION forbid_id_update();
CREATE TRIGGER "trg_tasks_forbid_id_update" BEFORE UPDATE OF "id" ON "tasks" FOR EACH ROW WHEN (OLD."id" IS DISTINCT FROM NEW."id") EXECUTE FUNCTION forbid_id_update();
CREATE TRIGGER "trg_csv_imports_forbid_id_update" BEFORE UPDATE OF "id" ON "csv_imports" FOR EACH ROW WHEN (OLD."id" IS DISTINCT FROM NEW."id") EXECUTE FUNCTION forbid_id_update();
