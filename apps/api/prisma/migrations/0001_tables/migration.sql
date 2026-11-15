-- 0001_tables：列挙型・15 表・主キー・外部キー・列の CHECK・シーケンス（詳細設計_データ 2.2、DES-048）
-- 前半は Prisma のスキーマから生成（prisma migrate diff）し、追記専用の表の identity と
-- tasks.sort_key の COLLATE "C" を手で直した。後半（CHECK・シーケンス）は手書き。

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('admin', 'member', 'viewer');

-- CreateEnum
CREATE TYPE "history_entity" AS ENUM ('task', 'process');

-- CreateEnum
CREATE TYPE "history_op" AS ENUM ('create', 'update', 'delete', 'import');

-- CreateEnum
CREATE TYPE "import_status" AS ENUM ('validated', 'committed', 'discarded');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "login_id" VARCHAR(64) NOT NULL,
    "display_name" VARCHAR(50) NOT NULL,
    "role" "user_role" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "password_hash" VARCHAR(255) NOT NULL,
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "initial_password_expires_at" TIMESTAMPTZ(3),
    "password_changed_at" TIMESTAMPTZ(3),
    "totp_secret_enc" BYTEA,
    "totp_enrolled_at" TIMESTAMPTZ(3),
    "totp_last_step" BIGINT,
    "mfa_enroll_code_hash" BYTEA,
    "mfa_enroll_code_expires_at" TIMESTAMPTZ(3),
    "mfa_enroll_code_issued_by" UUID,
    "anonymized_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "change_no" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id_hash" BYTEA NOT NULL,
    "user_id" UUID NOT NULL,
    "csrf_token" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_activity_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "absolute_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "mfa_verified_at" TIMESTAMPTZ(3),
    "reauth_at" TIMESTAMPTZ(3),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id_hash")
);

-- CreateTable
CREATE TABLE "login_throttles" (
    "login_key" CHAR(64) NOT NULL,
    "failed_count" SMALLINT NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "last_failed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_throttles_pkey" PRIMARY KEY ("login_key")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(50) NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "change_no" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "category_id" UUID NOT NULL,
    "description" VARCHAR(2000),
    "start_date" DATE,
    "end_date" DATE,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "archived_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "change_no" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_members" (
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "added_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "added_by" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "change_no" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "project_members_pkey" PRIMARY KEY ("project_id","user_id")
);

-- CreateTable
CREATE TABLE "processes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "change_no" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "processes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "statuses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(30) NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "is_done" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "change_no" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "statuses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" VARCHAR(50) NOT NULL,
    "value" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "change_no" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "notices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "body" VARCHAR(1000) NOT NULL,
    "display_from" TIMESTAMPTZ(3) NOT NULL,
    "display_until" TIMESTAMPTZ(3) NOT NULL,
    "maintenance_start" TIMESTAMPTZ(3),
    "maintenance_end" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "change_no" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID,

    CONSTRAINT "notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "process_id" UUID,
    "name" VARCHAR(100) NOT NULL,
    "status_id" UUID NOT NULL,
    "planned_start_date" DATE,
    "planned_end_date" DATE,
    "planned_hours" DECIMAL(5,2),
    "actual_hours" DECIMAL(5,2),
    "planned_assignee_id" UUID,
    "actual_assignee_id" UUID,
    "actual_start_at" TIMESTAMPTZ(3),
    "actual_end_at" TIMESTAMPTZ(3),
    "progress" SMALLINT NOT NULL DEFAULT 0,
    "memo" VARCHAR(2000),
    "sort_key" VARCHAR(64) COLLATE "C" NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,
    "change_no" BIGINT NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" UUID,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_histories" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
    "batch_id" UUID NOT NULL,
    "entity_type" "history_entity" NOT NULL,
    "entity_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "operation" "history_op" NOT NULL,
    "field_name" VARCHAR(40),
    "old_value" TEXT,
    "new_value" TEXT,
    "actor_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "import_id" UUID,

    CONSTRAINT "change_histories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_user_id" UUID,
    "attempted_login_id" VARCHAR(64),
    "action" VARCHAR(40) NOT NULL,
    "target_type" VARCHAR(30),
    "target_id" VARCHAR(64),
    "result" VARCHAR(10) NOT NULL,
    "reason_code" VARCHAR(40),
    "detail" JSONB,
    "ip_address" INET,
    "request_id" UUID,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "csv_imports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_by" UUID NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_sha256" CHAR(64) NOT NULL,
    "encoding" VARCHAR(16) NOT NULL,
    "status" "import_status" NOT NULL DEFAULT 'validated',
    "total_rows" INTEGER NOT NULL,
    "excluded_example_rows" INTEGER NOT NULL DEFAULT 0,
    "unknown_columns" JSONB NOT NULL DEFAULT '[]',
    "summary" JSONB NOT NULL,
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "mapping" JSONB,
    "result" JSONB,
    "expires_at" TIMESTAMPTZ(3) NOT NULL DEFAULT (now() + '24:00:00'::interval),
    "committed_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "csv_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "csv_import_rows" (
    "import_id" UUID NOT NULL,
    "row_no" INTEGER NOT NULL,
    "source_no" VARCHAR(20),
    "data" JSONB NOT NULL,

    CONSTRAINT "csv_import_rows_pkey" PRIMARY KEY ("import_id","row_no")
);

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_mfa_enroll_code_issued_by_fkey" FOREIGN KEY ("mfa_enroll_code_issued_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "processes" ADD CONSTRAINT "processes_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "processes" ADD CONSTRAINT "processes_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "statuses" ADD CONSTRAINT "statuses_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "settings" ADD CONSTRAINT "settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "notices" ADD CONSTRAINT "notices_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "notices" ADD CONSTRAINT "notices_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_status_id_fkey" FOREIGN KEY ("status_id") REFERENCES "statuses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_planned_assignee_id_fkey" FOREIGN KEY ("planned_assignee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_actual_assignee_id_fkey" FOREIGN KEY ("actual_assignee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_deleted_by_fkey" FOREIGN KEY ("deleted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "change_histories" ADD CONSTRAINT "change_histories_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "change_histories" ADD CONSTRAINT "change_histories_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "csv_imports" ADD CONSTRAINT "csv_imports_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "csv_import_rows" ADD CONSTRAINT "csv_import_rows_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "csv_imports"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- 手書き：シーケンス（DES-044・DES-036）
-- 変更番号。版管理する表のトリガー set_change_no()（0003）が採番する。
CREATE SEQUENCE "change_seq" AS BIGINT START WITH 1 INCREMENT BY 1 NO CYCLE;
-- 匿名化の連番（「匿名化済み-0001」の番号）。
CREATE SEQUENCE "anonymize_seq" AS BIGINT START WITH 1 INCREMENT BY 1 NO CYCLE;

-- 手書き：列の CHECK 制約（詳細設計_データ 2.2。Prisma のスキーマでは表せない）

-- users
ALTER TABLE "users"
  ADD CONSTRAINT "chk_users_login_id" CHECK ("login_id" ~ '^[a-z0-9][a-z0-9._@-]{2,63}$'),
  ADD CONSTRAINT "chk_users_display_name" CHECK (char_length("display_name") >= 1),
  ADD CONSTRAINT "chk_users_initial_pw_expiry" CHECK ("must_change_password" OR "initial_password_expires_at" IS NULL),
  ADD CONSTRAINT "chk_users_totp_enrolled" CHECK ("totp_enrolled_at" IS NULL OR "totp_secret_enc" IS NOT NULL),
  ADD CONSTRAINT "chk_users_mfa_code_pair" CHECK (("mfa_enroll_code_hash" IS NULL) = ("mfa_enroll_code_expires_at" IS NULL)),
  ADD CONSTRAINT "chk_users_version" CHECK ("version" >= 1);

-- sessions
ALTER TABLE "sessions"
  ADD CONSTRAINT "chk_sessions_id_hash" CHECK (octet_length("id_hash") = 32),
  ADD CONSTRAINT "chk_sessions_expiry" CHECK ("absolute_expires_at" > "created_at");

-- login_throttles
ALTER TABLE "login_throttles"
  ADD CONSTRAINT "chk_login_throttles_failed_count" CHECK ("failed_count" BETWEEN 0 AND 5);

-- categories
ALTER TABLE "categories"
  ADD CONSTRAINT "chk_categories_name" CHECK (char_length("name") >= 1),
  ADD CONSTRAINT "chk_categories_version" CHECK ("version" >= 1);

-- projects
ALTER TABLE "projects"
  ADD CONSTRAINT "chk_projects_name" CHECK (char_length("name") >= 1),
  ADD CONSTRAINT "chk_projects_description" CHECK ("description" <> ''),
  ADD CONSTRAINT "chk_projects_start_range" CHECK ("start_date" BETWEEN '2000-01-01' AND '2099-12-31'),
  ADD CONSTRAINT "chk_projects_end_range" CHECK ("end_date" BETWEEN '2000-01-01' AND '2099-12-31'),
  ADD CONSTRAINT "chk_projects_date_order" CHECK ("start_date" IS NULL OR "end_date" IS NULL OR "start_date" <= "end_date"),
  ADD CONSTRAINT "chk_projects_archived" CHECK ("is_archived" = ("archived_at" IS NOT NULL)),
  ADD CONSTRAINT "chk_projects_version" CHECK ("version" >= 1);

-- processes
ALTER TABLE "processes"
  ADD CONSTRAINT "chk_processes_name" CHECK (char_length("name") >= 1),
  ADD CONSTRAINT "chk_processes_version" CHECK ("version" >= 1);

-- statuses
ALTER TABLE "statuses"
  ADD CONSTRAINT "chk_statuses_name" CHECK (char_length("name") >= 1),
  ADD CONSTRAINT "chk_statuses_version" CHECK ("version" >= 1);

-- settings（期限間近日数は 0〜14 の整数。REQ-043）
ALTER TABLE "settings"
  ADD CONSTRAINT "chk_settings_due_soon_days" CHECK (
    "key" <> 'due_soon_days'
    OR (jsonb_typeof("value") = 'number' AND ("value" #>> '{}') ~ '^([0-9]|1[0-4])$')
  ),
  ADD CONSTRAINT "chk_settings_version" CHECK ("version" >= 1);

-- notices
ALTER TABLE "notices"
  ADD CONSTRAINT "chk_notices_body" CHECK (char_length("body") >= 1),
  ADD CONSTRAINT "chk_notices_display_period" CHECK ("display_from" < "display_until"),
  ADD CONSTRAINT "chk_notices_maintenance_pair" CHECK (("maintenance_start" IS NULL) = ("maintenance_end" IS NULL)),
  ADD CONSTRAINT "chk_notices_maintenance_order" CHECK ("maintenance_start" < "maintenance_end"),
  ADD CONSTRAINT "chk_notices_version" CHECK ("version" >= 1);

-- tasks
ALTER TABLE "tasks"
  ADD CONSTRAINT "chk_tasks_name" CHECK (char_length("name") >= 1),
  ADD CONSTRAINT "chk_tasks_planned_start_range" CHECK ("planned_start_date" BETWEEN '2000-01-01' AND '2099-12-31'),
  ADD CONSTRAINT "chk_tasks_planned_end_range" CHECK ("planned_end_date" BETWEEN '2000-01-01' AND '2099-12-31'),
  ADD CONSTRAINT "chk_tasks_planned_date_order" CHECK ("planned_start_date" IS NULL OR "planned_end_date" IS NULL OR "planned_start_date" <= "planned_end_date"),
  ADD CONSTRAINT "chk_tasks_planned_hours" CHECK ("planned_hours" >= 0),
  ADD CONSTRAINT "chk_tasks_actual_hours" CHECK ("actual_hours" >= 0),
  -- 実績日時は分までの精度（CSV の yyyy-mm-dd hh:mm との往復を厳密にするため）。
  ADD CONSTRAINT "chk_tasks_actual_start_minute" CHECK (date_trunc('minute', "actual_start_at") = "actual_start_at"),
  ADD CONSTRAINT "chk_tasks_actual_end_minute" CHECK (date_trunc('minute', "actual_end_at") = "actual_end_at"),
  -- 実績日時の範囲：日本時間 2000-01-01 00:00〜2099-12-31 23:59（設計 v0.5。共有スキーマと同じ）
  ADD CONSTRAINT "chk_tasks_actual_start_range" CHECK ("actual_start_at" BETWEEN '2000-01-01 00:00+09' AND '2099-12-31 23:59+09'),
  ADD CONSTRAINT "chk_tasks_actual_end_range" CHECK ("actual_end_at" BETWEEN '2000-01-01 00:00+09' AND '2099-12-31 23:59+09'),
  ADD CONSTRAINT "chk_tasks_actual_time_order" CHECK ("actual_start_at" IS NULL OR "actual_end_at" IS NULL OR "actual_start_at" <= "actual_end_at"),
  ADD CONSTRAINT "chk_tasks_progress" CHECK ("progress" BETWEEN 0 AND 100),
  ADD CONSTRAINT "chk_tasks_memo" CHECK ("memo" <> ''),
  ADD CONSTRAINT "chk_tasks_sort_key" CHECK ("sort_key" ~ '^[0-9A-Za-z]+$'),
  ADD CONSTRAINT "chk_tasks_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by" IS NULL)),
  ADD CONSTRAINT "chk_tasks_version" CHECK ("version" >= 1);

-- change_histories（field_name は update のときだけ入る）
ALTER TABLE "change_histories"
  ADD CONSTRAINT "chk_ch_field_name" CHECK (("operation" = 'update') = ("field_name" IS NOT NULL));

-- audit_logs
ALTER TABLE "audit_logs"
  ADD CONSTRAINT "chk_audit_result" CHECK ("result" IN ('success', 'failure'));

-- csv_imports
ALTER TABLE "csv_imports"
  ADD CONSTRAINT "chk_csv_imports_encoding" CHECK ("encoding" IN ('UTF-8', 'Shift_JIS')),
  ADD CONSTRAINT "chk_csv_imports_total_rows" CHECK ("total_rows" BETWEEN 0 AND 5000);
