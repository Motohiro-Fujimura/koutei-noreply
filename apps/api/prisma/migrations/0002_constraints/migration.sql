-- 0002_constraints：索引と複合外部キー（詳細設計_データ 2.3・DES-046）
-- 前半は Prisma のスキーマから生成した索引。後半は Prisma で表せない部分索引・複合外部キー（手書き）。

-- CreateIndex
CREATE UNIQUE INDEX "uq_users_login_id" ON "users"("login_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_users_display_name" ON "users"("display_name");

-- CreateIndex
CREATE INDEX "idx_sessions_user_id" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "idx_sessions_expiry" ON "sessions"("absolute_expires_at");

-- CreateIndex
CREATE INDEX "idx_sessions_last_activity" ON "sessions"("last_activity_at");

-- CreateIndex
CREATE INDEX "idx_login_throttles_updated_at" ON "login_throttles"("updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "uq_projects_name" ON "projects"("name");

-- CreateIndex
CREATE INDEX "idx_projects_category" ON "projects"("category_id");

-- CreateIndex
CREATE INDEX "idx_project_members_change_no" ON "project_members"("change_no");

-- CreateIndex
CREATE INDEX "idx_processes_change_no" ON "processes"("change_no");

-- CreateIndex
CREATE UNIQUE INDEX "uq_processes_project_id_id" ON "processes"("project_id", "id");

-- CreateIndex
CREATE INDEX "idx_tasks_change_no" ON "tasks"("change_no");

-- CreateIndex
CREATE INDEX "idx_ch_entity" ON "change_histories"("entity_id", "occurred_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "idx_ch_project" ON "change_histories"("project_id", "occurred_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "brin_ch_occurred_at" ON "change_histories" USING BRIN ("occurred_at");

-- CreateIndex
CREATE INDEX "brin_audit_occurred_at" ON "audit_logs" USING BRIN ("occurred_at");

-- CreateIndex
CREATE INDEX "idx_audit_actor" ON "audit_logs"("actor_user_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "idx_csv_imports_expiry" ON "csv_imports"("expires_at");

-- 手書き：Prisma のスキーマで表せない索引・外部キー（詳細設計_データ 2.3・2.2.11）

-- 部分一意索引：論理削除した名前は再利用できる
CREATE UNIQUE INDEX "uq_categories_name_active" ON "categories"("name") WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "uq_processes_project_name" ON "processes"("project_id", "name") WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "uq_statuses_name_active" ON "statuses"("name") WHERE "deleted_at" IS NULL;

-- 部分索引：有効なメンバーだけ（全 API の認可の判定。NFR-010）
CREATE INDEX "idx_project_members_user" ON "project_members"("user_id") WHERE "deleted_at" IS NULL;

-- tasks の部分索引（削除済みを除く）。idx_tasks_change_no だけは削除の検知のため全行（0002 の Prisma 部分）
CREATE INDEX "idx_tasks_project_active" ON "tasks"("project_id", "sort_key", "id") WHERE "deleted_at" IS NULL;
CREATE INDEX "idx_tasks_status_sort" ON "tasks"("status_id", "sort_key", "id") WHERE "deleted_at" IS NULL;
CREATE INDEX "idx_tasks_planned_assignee" ON "tasks"("planned_assignee_id") WHERE "deleted_at" IS NULL;
CREATE INDEX "idx_tasks_actual_assignee" ON "tasks"("actual_assignee_id") WHERE "deleted_at" IS NULL;
CREATE INDEX "idx_tasks_planned_end" ON "tasks"("planned_end_date") WHERE "deleted_at" IS NULL;
CREATE INDEX "idx_tasks_process" ON "tasks"("process_id") WHERE "process_id" IS NOT NULL AND "deleted_at" IS NULL;

-- 複合外部キー：他のプロジェクトの工程を指せない（MATCH SIMPLE。process_id が NULL のときは検査しない）
ALTER TABLE "tasks"
  ADD CONSTRAINT "fk_tasks_process_same_project"
  FOREIGN KEY ("project_id", "process_id") REFERENCES "processes"("project_id", "id")
  MATCH SIMPLE ON DELETE RESTRICT ON UPDATE RESTRICT;
