CREATE TABLE "agent_profiles" (
	"client_id" text NOT NULL,
	"user_id" text NOT NULL,
	"declared_name" text,
	"declared_image" text,
	"alias_name" text,
	"alias_image" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_profiles_client_id_user_id_pk" PRIMARY KEY("client_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "agent_webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"webhook_id" text NOT NULL,
	"notification_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_webhooks" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text NOT NULL,
	"source" text NOT NULL,
	"format" text DEFAULT 'standard' NOT NULL,
	"url" text NOT NULL,
	"secret" text NOT NULL,
	"token" text,
	"events" text[] NOT NULL,
	"workspace_id" text,
	"event_name" text,
	"arguments" jsonb,
	"expires_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"last_status" text,
	"last_delivery_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_webhooks_https_check" CHECK ("agent_webhooks"."url" like 'https://%')
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_source_check";--> statement-breakpoint
ALTER TABLE "agent_profiles" ADD CONSTRAINT "agent_profiles_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_profiles" ADD CONSTRAINT "agent_profiles_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_deliveries" ADD CONSTRAINT "agent_webhook_deliveries_webhook_id_agent_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."agent_webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_deliveries" ADD CONSTRAINT "agent_webhook_deliveries_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhooks" ADD CONSTRAINT "agent_webhooks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_webhook_delivery_unique_idx" ON "agent_webhook_deliveries" USING btree ("webhook_id","notification_id");--> statement-breakpoint
CREATE INDEX "agent_webhook_delivery_pending_idx" ON "agent_webhook_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "agent_webhooks_identity_idx" ON "agent_webhooks" USING btree ("client_id","user_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_source_check" CHECK (("notifications"."kind" in ('mention', 'comment_reply') and "notifications"."comment_id" is not null and "notifications"."task_id" is null) or ("notifications"."kind" in ('task_assigned', 'task_reminder', 'task_completed') and "notifications"."task_id" is not null and "notifications"."comment_id" is null));--> statement-breakpoint
CREATE OR REPLACE FUNCTION amate_agent_name(agent_client_id text, agent_user_id text) RETURNS text LANGUAGE sql STABLE AS $$
  select coalesce(
    (select nullif(trim(coalesce(nullif(trim(p.alias_name), ''), p.declared_name)), '') from agent_profiles p where p.client_id = agent_client_id and p.user_id = agent_user_id),
    (select nullif(trim(c.name), '') from oauth_client c where c.client_id = agent_client_id),
    'Agente MCP')
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION amate_agent_image(agent_client_id text, agent_user_id text) RETURNS text LANGUAGE sql STABLE AS $$
  select coalesce(
    (select coalesce(nullif(trim(p.alias_image), ''), nullif(trim(p.declared_image), '')) from agent_profiles p where p.client_id = agent_client_id and p.user_id = agent_user_id),
    (select c.icon from oauth_client c where c.client_id = agent_client_id))
$$;
