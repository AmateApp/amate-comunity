CREATE TABLE "support_incident_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"provider" text NOT NULL,
	"credentials" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"target" jsonb
);
--> statement-breakpoint
CREATE TABLE "support_incident_settings" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"mode" text DEFAULT 'amate' NOT NULL,
	"provider" text,
	"folder_id" text,
	"last_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "support_incident_routing" CHECK (("support_incident_settings"."mode" = 'amate' and "support_incident_settings"."provider" is null) or ("support_incident_settings"."mode" in ('external', 'both') and "support_incident_settings"."provider" is not null and "support_incident_settings"."provider" in ('linear', 'jira')))
);
--> statement-breakpoint
CREATE TABLE "support_incidents" (
	"request_key" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"number" integer NOT NULL,
	"document_id" text,
	"category" text,
	"connection_id" text,
	"target" jsonb,
	"payload" jsonb,
	"delivery" text,
	"remote_key" text,
	"remote_url" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_try" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "incident_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "support_turns" ADD COLUMN "incident" jsonb;--> statement-breakpoint
ALTER TABLE "support_incident_connections" ADD CONSTRAINT "support_incident_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_incident_settings" ADD CONSTRAINT "support_incident_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_incident_settings" ADD CONSTRAINT "support_incident_settings_folder_id_documents_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_incidents" ADD CONSTRAINT "support_incidents_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_incidents" ADD CONSTRAINT "support_incidents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "support_incident_workspace_provider" ON "support_incident_connections" USING btree ("workspace_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "support_incident_number" ON "support_incidents" USING btree ("workspace_id","number");--> statement-breakpoint
CREATE INDEX "support_incident_dispatch" ON "support_incidents" USING btree ("delivery","next_try");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "incident_documents_private" CHECK (not "documents"."incident_only" or "documents"."publication" = 'private');--> statement-breakpoint
-- Incident documents are only read by the workspace incident register.
CREATE OR REPLACE FUNCTION support_public_tree(w text)
RETURNS TABLE(document_id text, visible boolean) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE tree(id, visible) AS (
    SELECT id, publication = 'public' FROM documents
    WHERE workspace_id = w AND parent_id IS NULL AND deleted_at IS NULL AND purged_at IS NULL AND NOT incident_only
    UNION ALL
    SELECT d.id, CASE WHEN d.publication = 'inherit' THEN t.visible ELSE d.publication = 'public' END
    FROM documents d JOIN tree t ON t.id = d.parent_id
    WHERE d.workspace_id = w AND d.deleted_at IS NULL AND d.purged_at IS NULL AND NOT d.incident_only
  ) SELECT id, visible FROM tree;
$$;
