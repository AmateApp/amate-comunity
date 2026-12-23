CREATE TABLE "support_operator_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"kind" text NOT NULL,
	"author_id" text,
	"author" text NOT NULL,
	"text" text NOT NULL,
	"control_version" integer NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_workflows" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"graph" jsonb NOT NULL,
	"channels" text[] DEFAULT '{}' NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "support_agents" ADD COLUMN "workflows_managed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "workflow_id" text;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "workflow_revision" integer;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "node_id" text;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "control" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "control_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "assignee" text;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "assistance" jsonb;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD COLUMN "destination" text;--> statement-breakpoint
ALTER TABLE "support_turns" ADD COLUMN "agent_name" text;--> statement-breakpoint
ALTER TABLE "support_turns" ADD COLUMN "control_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "support_turns" ADD COLUMN "deferred" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "support_turns" ADD COLUMN "steps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "support_operator_messages" ADD CONSTRAINT "support_operator_messages_conversation_id_support_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."support_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_workflows" ADD CONSTRAINT "support_workflows_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_operator_conversation" ON "support_operator_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "support_operator_queue" ON "support_operator_messages" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "support_workflows_workspace" ON "support_workflows" USING btree ("workspace_id","active");--> statement-breakpoint
ALTER TABLE "support_conversations" ADD CONSTRAINT "support_conversations_workflow_id_support_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."support_workflows"("id") ON DELETE set null ON UPDATE no action;