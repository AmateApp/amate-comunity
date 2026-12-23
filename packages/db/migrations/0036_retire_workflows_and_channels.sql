CREATE TABLE "ai_usage" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"state" text DEFAULT 'working' NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"charge_micros" bigint DEFAULT 0 NOT NULL,
	"generation_id" text,
	"customer" text,
	"report_after" timestamp with time zone DEFAULT now() NOT NULL,
	"reported_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Preserve settled charges, outstanding meter events and Scriba reservations without retaining channel content.
INSERT INTO ai_usage (id, workspace_id, state, model, input_tokens, output_tokens, reserved_micros, charge_micros, generation_id, customer, report_after, reported_at, created_at)
SELECT id, workspace_id, CASE WHEN channel <> 'scriba' AND state = 'working' THEN 'failed' ELSE state END,
       model, input_tokens, output_tokens, CASE WHEN channel = 'scriba' THEN reserved_micros ELSE 0 END,
       charge_micros, generation_id, customer, report_after, reported_at, created_at
FROM support_turns
WHERE channel = 'scriba' OR charge_micros > 0 OR input_tokens > 0 OR output_tokens > 0;
--> statement-breakpoint
-- These hidden pages and folders were generated exclusively for incident reports and analytics.
DELETE FROM documents WHERE incident_only AND scriba_memory_owner IS NULL;
--> statement-breakpoint
DROP TABLE
  support_agents,
  support_analytics_reports,
  support_connector_policies,
  support_conversation_entries,
  support_conversations,
  support_inbox,
  support_incident_connections,
  support_incident_settings,
  support_incidents,
  support_mail_messages,
  support_mailboxes,
  support_operator_messages,
  support_slack_events,
  support_slack_installations,
  support_ticket_events,
  support_ticket_sources,
  support_turns,
  support_workflows;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION support_public_tree(w text)
RETURNS TABLE(document_id text, visible boolean) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE tree(id, visible) AS (
    SELECT id, publication = 'public' FROM documents
    WHERE workspace_id = w AND parent_id IS NULL AND deleted_at IS NULL AND purged_at IS NULL AND scriba_memory_owner IS NULL
    UNION ALL
    SELECT d.id, CASE WHEN d.publication = 'inherit' THEN t.visible ELSE d.publication = 'public' END
    FROM documents d JOIN tree t ON t.id = d.parent_id
    WHERE d.workspace_id = w AND d.deleted_at IS NULL AND d.purged_at IS NULL AND d.scriba_memory_owner IS NULL
  ) SELECT id, visible FROM tree;
$$;
--> statement-breakpoint
UPDATE oauth_client SET scopes = array_remove(array_remove(scopes, 'workflows:write'), 'workflows:publish')
WHERE scopes && ARRAY['workflows:write', 'workflows:publish'];
--> statement-breakpoint
UPDATE oauth_client SET client_credentials_scopes = array_remove(array_remove(client_credentials_scopes, 'workflows:write'), 'workflows:publish')
WHERE client_credentials_scopes && ARRAY['workflows:write', 'workflows:publish'];
--> statement-breakpoint
UPDATE oauth_consent SET scopes = array_remove(array_remove(scopes, 'workflows:write'), 'workflows:publish')
WHERE scopes && ARRAY['workflows:write', 'workflows:publish'];
--> statement-breakpoint
UPDATE oauth_access_token SET scopes = array_remove(array_remove(scopes, 'workflows:write'), 'workflows:publish')
WHERE scopes && ARRAY['workflows:write', 'workflows:publish'];
--> statement-breakpoint
UPDATE oauth_refresh_token SET scopes = array_remove(array_remove(scopes, 'workflows:write'), 'workflows:publish')
WHERE scopes && ARRAY['workflows:write', 'workflows:publish'];
--> statement-breakpoint
UPDATE oauth_resource SET allowed_scopes = array_remove(array_remove(allowed_scopes, 'workflows:write'), 'workflows:publish')
WHERE allowed_scopes && ARRAY['workflows:write', 'workflows:publish'];
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "incident_documents_private";--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "scriba_memory_private";--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_workspace_idx" ON "ai_usage" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_created_idx" ON "ai_usage" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "incident_only";--> statement-breakpoint
ALTER TABLE "support_closures" DROP COLUMN "phone_id";--> statement-breakpoint
ALTER TABLE "support_closures" DROP COLUMN "webhook_id";--> statement-breakpoint
ALTER TABLE "support_plans" DROP COLUMN "whatsapp";--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "scriba_memory_private" CHECK (("documents"."scriba_memory_owner" is null and "documents"."scriba_memory_entry" is null) or ("documents"."scriba_memory_owner" is not null and "documents"."scriba_memory_entry" is not null and "documents"."publication" = 'private' and (("documents"."scriba_memory_entry" = 'folder' and "documents"."kind" = 'folder') or ("documents"."scriba_memory_entry" in ('guide', 'notes') and "documents"."kind" = 'page'))));
