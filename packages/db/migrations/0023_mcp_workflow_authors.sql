ALTER TABLE "support_workflows" ADD COLUMN "author_user_id" text;--> statement-breakpoint
ALTER TABLE "support_workflows" ADD COLUMN "author_client_id" text;--> statement-breakpoint
ALTER TABLE "support_workflows" ADD COLUMN "author_client_name" text;--> statement-breakpoint
ALTER TABLE "support_workflows" ADD CONSTRAINT "support_workflows_author_user_id_user_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_workflows" ADD CONSTRAINT "support_workflows_author_client_id_oauth_client_client_id_fk" FOREIGN KEY ("author_client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_workflows_author" ON "support_workflows" USING btree ("workspace_id","author_user_id","author_client_id","id");