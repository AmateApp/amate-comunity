CREATE TABLE "scriba_conversation_settings" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"memory_enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "scriba_conversation_settings_pk" PRIMARY KEY("workspace_id","user_id","conversation_id")
);
--> statement-breakpoint
ALTER TABLE "scriba_turns" ADD COLUMN "memory_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "scriba_conversation_settings" ADD CONSTRAINT "scriba_conversation_settings_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;
