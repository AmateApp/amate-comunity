CREATE TABLE "application_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version_id" text NOT NULL,
	"user_id" text NOT NULL,
	"entry" text,
	"submission" text,
	"delivery" text
);
--> statement-breakpoint
CREATE TABLE "application_shared_state" (
	"version_id" text PRIMARY KEY NOT NULL,
	"shared" text,
	"managed" text
);
--> statement-breakpoint
ALTER TABLE "application_participants" ADD CONSTRAINT "application_participants_version_id_application_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."application_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_participants" ADD CONSTRAINT "application_participants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_shared_state" ADD CONSTRAINT "application_shared_state_version_id_application_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."application_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_participant_identity" ON "application_participants" USING btree ("version_id","user_id");