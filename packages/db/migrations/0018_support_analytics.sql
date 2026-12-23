CREATE TABLE "support_analytics_reports" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"folder_id" text NOT NULL,
	"document_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_conversation_entries" (
	"conversation_id" text NOT NULL,
	"request_key" text NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"outcome" text,
	"kind" text DEFAULT 'chat' NOT NULL,
	"delivery" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_conversation_entries_conversation_id_request_key_pk" PRIMARY KEY("conversation_id","request_key")
);
--> statement-breakpoint
CREATE TABLE "support_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"channel" text NOT NULL,
	"visitor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_message_at" timestamp with time zone NOT NULL,
	"last_agent_at" timestamp with time zone,
	"agent_outcome" text,
	"survey_request_key" text,
	"survey_sent_at" timestamp with time zone,
	"resolved" boolean,
	"rating" integer,
	"feedback" text,
	"rated_at" timestamp with time zone,
	CONSTRAINT "support_conversation_rating" CHECK ("support_conversations"."rating" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "support_turns" ADD COLUMN "conversation_id" text;--> statement-breakpoint
ALTER TABLE "support_turns" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "support_analytics_reports" ADD CONSTRAINT "support_analytics_reports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_analytics_reports" ADD CONSTRAINT "support_analytics_reports_folder_id_documents_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_analytics_reports" ADD CONSTRAINT "support_analytics_reports_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_conversation_entries" ADD CONSTRAINT "support_conversation_entries_conversation_id_support_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."support_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_conversations" ADD CONSTRAINT "support_conversations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_conversation_entries_time_idx" ON "support_conversation_entries" USING btree ("conversation_id","created_at","request_key");--> statement-breakpoint
CREATE INDEX "support_conversation_entry_request_idx" ON "support_conversation_entries" USING btree ("request_key");--> statement-breakpoint
CREATE INDEX "support_conversations_visitor_idx" ON "support_conversations" USING btree ("workspace_id","channel","visitor","last_message_at");--> statement-breakpoint
CREATE INDEX "support_conversations_workspace_idx" ON "support_conversations" USING btree ("workspace_id","last_message_at","id");--> statement-breakpoint
ALTER TABLE "support_turns" ADD CONSTRAINT "support_turns_conversation_id_support_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."support_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_turn_conversation_idx" ON "support_turns" USING btree ("conversation_id");