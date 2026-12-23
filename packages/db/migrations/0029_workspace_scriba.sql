CREATE TABLE "scriba_turns" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"request_id" text NOT NULL,
	"role" text NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"state" text DEFAULT 'working' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "scriba_model" text;--> statement-breakpoint
ALTER TABLE "scriba_turns" ADD CONSTRAINT "scriba_turns_workspace_id_user_id_workspace_members_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scriba_member_request" ON "scriba_turns" USING btree ("workspace_id","user_id","request_id");--> statement-breakpoint
CREATE INDEX "scriba_member_history" ON "scriba_turns" USING btree ("workspace_id","user_id","created_at");