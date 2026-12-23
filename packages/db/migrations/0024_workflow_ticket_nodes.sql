CREATE TABLE "support_ticket_events" (
	"id" text PRIMARY KEY NOT NULL,
	"source_id" text NOT NULL,
	"remote_key" text NOT NULL,
	"remote_url" text NOT NULL,
	"question" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_try" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_ticket_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"provider" text NOT NULL,
	"binding" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	"until" timestamp with time zone,
	"cursor" text,
	"lease" text,
	"next_poll" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "ticket_source" jsonb;--> statement-breakpoint
ALTER TABLE "support_incidents" ADD COLUMN "workflow_id" text;--> statement-breakpoint
ALTER TABLE "support_incidents" ADD COLUMN "node_id" text;--> statement-breakpoint
ALTER TABLE "support_incidents" ADD COLUMN "conversation_id" text;--> statement-breakpoint
ALTER TABLE "support_incidents" ADD COLUMN "channel" text;--> statement-breakpoint
ALTER TABLE "support_ticket_events" ADD CONSTRAINT "support_ticket_events_source_id_support_ticket_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."support_ticket_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_ticket_sources" ADD CONSTRAINT "support_ticket_sources_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_ticket_sources" ADD CONSTRAINT "support_ticket_sources_workflow_id_support_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."support_workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_ticket_event_due" ON "support_ticket_events" USING btree ("state","next_try");--> statement-breakpoint
CREATE UNIQUE INDEX "support_ticket_source_provider" ON "support_ticket_sources" USING btree ("workspace_id","provider");--> statement-breakpoint
CREATE INDEX "support_ticket_source_due" ON "support_ticket_sources" USING btree ("next_poll");--> statement-breakpoint
CREATE INDEX "support_incident_conversation" ON "support_incidents" USING btree ("workspace_id","conversation_id","number");