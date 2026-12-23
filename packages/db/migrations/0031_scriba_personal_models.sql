CREATE TABLE "scriba_preferences" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"mode" text DEFAULT 'workspace' NOT NULL,
	"provider" text,
	"model" text,
	"credentials" text,
	"account_label" text,
	"project" text,
	"host_id" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "scriba_preferences_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "scriba_turns" ADD COLUMN "local_step" text;--> statement-breakpoint
ALTER TABLE "scriba_turns" ADD COLUMN "local_reply" text;--> statement-breakpoint
ALTER TABLE "scriba_preferences" ADD CONSTRAINT "scriba_preferences_workspace_id_user_id_workspace_members_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;