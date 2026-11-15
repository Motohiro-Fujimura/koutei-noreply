-- 0003_sync：変更番号の採番の仕組み（詳細設計_データ 2.7、ADR-005）
-- 版管理する表への INSERT／UPDATE のたびに、トリガーが change_no を採番する。
-- 書き込みトランザクションの直列化（pg_advisory_xact_lock）はアプリ側の withWriteTransaction() が行う。

CREATE FUNCTION set_change_no() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.change_no := nextval('public.change_seq');
  RETURN NEW;
END
$$;

-- users は、表示名・権限・有効／無効などの更新のときだけ変更番号を進める。
-- ログインのたびの totp_last_step などの内部更新で「名簿が変わった」と全員に伝わるのを避ける。
CREATE TRIGGER "trg_users_change_no"
  BEFORE INSERT OR UPDATE OF "login_id", "display_name", "role", "is_active", "anonymized_at"
  ON "users" FOR EACH ROW EXECUTE FUNCTION set_change_no();

CREATE TRIGGER "trg_categories_change_no" BEFORE INSERT OR UPDATE ON "categories" FOR EACH ROW EXECUTE FUNCTION set_change_no();
CREATE TRIGGER "trg_projects_change_no" BEFORE INSERT OR UPDATE ON "projects" FOR EACH ROW EXECUTE FUNCTION set_change_no();
CREATE TRIGGER "trg_project_members_change_no" BEFORE INSERT OR UPDATE ON "project_members" FOR EACH ROW EXECUTE FUNCTION set_change_no();
CREATE TRIGGER "trg_processes_change_no" BEFORE INSERT OR UPDATE ON "processes" FOR EACH ROW EXECUTE FUNCTION set_change_no();
CREATE TRIGGER "trg_statuses_change_no" BEFORE INSERT OR UPDATE ON "statuses" FOR EACH ROW EXECUTE FUNCTION set_change_no();
CREATE TRIGGER "trg_settings_change_no" BEFORE INSERT OR UPDATE ON "settings" FOR EACH ROW EXECUTE FUNCTION set_change_no();
CREATE TRIGGER "trg_tasks_change_no" BEFORE INSERT OR UPDATE ON "tasks" FOR EACH ROW EXECUTE FUNCTION set_change_no();
CREATE TRIGGER "trg_notices_change_no" BEFORE INSERT OR UPDATE ON "notices" FOR EACH ROW EXECUTE FUNCTION set_change_no();

-- いま確定している最新の変更番号。一覧・ビューの API は、データを読む前にこの値を読んで cursor として返す。
-- tasks・processes・project_members は change_no の索引で引く。他は小さな表のため全件走査。
CREATE FUNCTION current_change_no() RETURNS bigint
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT GREATEST(
    (SELECT COALESCE(max(change_no), 0) FROM public.tasks),
    (SELECT COALESCE(max(change_no), 0) FROM public.processes),
    (SELECT COALESCE(max(change_no), 0) FROM public.project_members),
    (SELECT COALESCE(max(change_no), 0) FROM public.projects),
    (SELECT COALESCE(max(change_no), 0) FROM public.users),
    (SELECT COALESCE(max(change_no), 0) FROM public.categories),
    (SELECT COALESCE(max(change_no), 0) FROM public.statuses),
    (SELECT COALESCE(max(change_no), 0) FROM public.settings),
    (SELECT COALESCE(max(change_no), 0) FROM public.notices)
  )
$$;
