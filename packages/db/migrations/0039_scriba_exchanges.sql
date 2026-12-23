CREATE TABLE "scriba_devices" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"signature_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scriba_exchange_events" (
	"id" text PRIMARY KEY NOT NULL,
	"exchange_id" text NOT NULL,
	"sequence" bigserial NOT NULL,
	"version" integer NOT NULL,
	"sender_id" text NOT NULL,
	"action" text NOT NULL,
	"commitment" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scriba_exchanges" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"author_id" text NOT NULL,
	"recipient_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"document_id" text,
	"kind" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"version" integer NOT NULL,
	"proposal_id" text,
	"approved_work" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scriba_exchange_distinct_members" CHECK ("scriba_exchanges"."author_id" <> "scriba_exchanges"."recipient_id")
);
--> statement-breakpoint
CREATE TABLE "scriba_key_packages" (
	"id" text PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"data" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scriba_devices" ADD CONSTRAINT "scriba_devices_workspace_id_user_id_workspace_members_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scriba_exchange_events" ADD CONSTRAINT "scriba_exchange_events_exchange_id_scriba_exchanges_id_fk" FOREIGN KEY ("exchange_id") REFERENCES "public"."scriba_exchanges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scriba_exchanges" ADD CONSTRAINT "scriba_exchanges_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scriba_exchanges" ADD CONSTRAINT "scriba_exchanges_workspace_id_author_id_workspace_members_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id","author_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scriba_exchanges" ADD CONSTRAINT "scriba_exchanges_workspace_id_recipient_id_workspace_members_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id","recipient_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scriba_key_packages" ADD CONSTRAINT "scriba_key_packages_device_id_scriba_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."scriba_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scriba_devices_member" ON "scriba_devices" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scriba_exchange_version" ON "scriba_exchange_events" USING btree ("exchange_id","version");--> statement-breakpoint
CREATE INDEX "scriba_exchange_sequence" ON "scriba_exchange_events" USING btree ("sequence");--> statement-breakpoint
CREATE INDEX "scriba_exchange_author" ON "scriba_exchanges" USING btree ("workspace_id","author_id","updated_at");--> statement-breakpoint
CREATE INDEX "scriba_exchange_recipient" ON "scriba_exchanges" USING btree ("workspace_id","recipient_id","updated_at");--> statement-breakpoint
CREATE INDEX "scriba_key_packages_device" ON "scriba_key_packages" USING btree ("device_id","expires_at");