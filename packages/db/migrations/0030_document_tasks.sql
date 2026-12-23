CREATE TABLE "document_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"sequence" bigserial NOT NULL,
	"document_id" text NOT NULL,
	"block_id" text,
	"title" text NOT NULL,
	"status" text DEFAULT 'todo' NOT NULL,
	"due_at" timestamp with time zone,
	"remind_at" timestamp with time zone,
	"creator_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "document_tasks_status_check" CHECK ("document_tasks"."status" in ('todo', 'in_progress', 'done'))
);
--> statement-breakpoint
CREATE TABLE "task_assignees" (
	"task_id" text NOT NULL,
	"actor_key" text NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text,
	CONSTRAINT "task_assignees_task_id_actor_key_pk" PRIMARY KEY("task_id","actor_key")
);
--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "comment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "email_task_reminders" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "kind" text DEFAULT 'mention' NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "task_id" text;--> statement-breakpoint
ALTER TABLE "document_tasks" ADD CONSTRAINT "document_tasks_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_assignees" ADD CONSTRAINT "task_assignees_task_id_document_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."document_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_assignees" ADD CONSTRAINT "task_assignees_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_assignees" ADD CONSTRAINT "task_assignees_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_tasks_page_idx" ON "document_tasks" USING btree ("document_id","sequence") WHERE "document_tasks"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "task_assignees_identity_idx" ON "task_assignees" USING btree ("actor_key","task_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_task_id_document_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."document_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_task_idx" ON "notifications" USING btree ("task_id","kind","recipient_key");--> statement-breakpoint
CREATE INDEX "notification_delivery_time_idx" ON "notifications" USING btree ("user_id","created_at","sequence");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_source_check" CHECK (("notifications"."kind" = 'mention' and "notifications"."comment_id" is not null and "notifications"."task_id" is null) or ("notifications"."kind" in ('task_assigned', 'task_reminder') and "notifications"."task_id" is not null and "notifications"."comment_id" is null));