CREATE TABLE "scriba_files" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text,
	"user_id" text,
	"conversation_id" text NOT NULL,
	"turn_id" text,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"bytes" integer NOT NULL,
	"ready" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scriba_turns" ADD COLUMN "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "scriba_files" ADD CONSTRAINT "scriba_files_turn_id_scriba_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."scriba_turns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scriba_files" ADD CONSTRAINT "scriba_files_workspace_id_user_id_workspace_members_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scriba_files_owner" ON "scriba_files" USING btree ("workspace_id","user_id","conversation_id");--> statement-breakpoint
CREATE INDEX "scriba_files_expiry" ON "scriba_files" USING btree ("expires_at");