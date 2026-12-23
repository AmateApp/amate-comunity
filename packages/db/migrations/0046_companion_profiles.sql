CREATE TABLE "companion_profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"name" text,
	"setup_workspace_id" text
);
--> statement-breakpoint
ALTER TABLE "companion_profiles" ADD CONSTRAINT "companion_profiles_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "companion_profiles" ADD CONSTRAINT "companion_profiles_setup_workspace_id_workspaces_id_fk" FOREIGN KEY ("setup_workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;