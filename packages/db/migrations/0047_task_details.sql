ALTER TABLE "document_tasks" ADD COLUMN "detail_document_id" text;--> statement-breakpoint
ALTER TABLE "document_tasks" ADD COLUMN "priority" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "task_labels" jsonb;--> statement-breakpoint
ALTER TABLE "document_tasks" ADD CONSTRAINT "document_tasks_detail_document_id_documents_id_fk" FOREIGN KEY ("detail_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_tasks" ADD CONSTRAINT "document_tasks_priority_check" CHECK ("document_tasks"."priority" in ('none', 'urgent', 'high', 'medium', 'low'));