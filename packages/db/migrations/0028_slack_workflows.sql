CREATE TABLE "support_slack_events" (
	"id" text PRIMARY KEY NOT NULL,
	"installation_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"thread_ts" text NOT NULL,
	"question" text NOT NULL,
	"workflow_id" text NOT NULL,
	"revision" integer NOT NULL,
	"assistance_key" text,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_try" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_slack_installations" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"team_id" text NOT NULL,
	"team_name" text NOT NULL,
	"app_id" text NOT NULL,
	"bot_user_id" text NOT NULL,
	"credentials" text NOT NULL,
	"scopes" text[] NOT NULL,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_slack_installations_workspace_id_unique" UNIQUE("workspace_id"),
	CONSTRAINT "support_slack_installations_team_id_unique" UNIQUE("team_id")
);
--> statement-breakpoint
ALTER TABLE "support_operator_messages" ADD COLUMN "context" jsonb;--> statement-breakpoint
ALTER TABLE "support_slack_events" ADD CONSTRAINT "support_slack_events_installation_id_support_slack_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."support_slack_installations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_slack_installations" ADD CONSTRAINT "support_slack_installations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_slack_event_due" ON "support_slack_events" USING btree ("state","next_try");--> statement-breakpoint
CREATE INDEX "support_slack_event_thread" ON "support_slack_events" USING btree ("installation_id","channel_id","thread_ts");