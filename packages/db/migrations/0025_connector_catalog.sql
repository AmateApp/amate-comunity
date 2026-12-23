CREATE TABLE "support_connector_policies" (
	"workspace_id" text NOT NULL,
	"connector" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"can_read" boolean DEFAULT true NOT NULL,
	"can_write" boolean DEFAULT true NOT NULL,
	CONSTRAINT "support_connector_policies_workspace_id_connector_pk" PRIMARY KEY("workspace_id","connector")
);
--> statement-breakpoint
ALTER TABLE "support_incident_connections" ADD COLUMN "granted_permissions" text[];--> statement-breakpoint
ALTER TABLE "support_connector_policies" ADD CONSTRAINT "support_connector_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Move the existing document-retention choice into each previously configured ticket output.
UPDATE support_workflows f
SET graph = jsonb_set(f.graph, '{nodes}', (
  SELECT jsonb_agg(CASE WHEN n->'data'->>'kind' = 'ticketOutput' AND NOT (n->'data' ? 'keepCopy')
    THEN jsonb_set(n, '{data,keepCopy}', to_jsonb(COALESCE((SELECT s.mode FROM support_incident_settings s WHERE s.workspace_id = f.workspace_id), 'amate') <> 'external'))
    ELSE n END ORDER BY position)
  FROM jsonb_array_elements(f.graph->'nodes') WITH ORDINALITY AS items(n,position)
))
WHERE f.graph->'nodes' @> '[{"data":{"kind":"ticketOutput"}}]'::jsonb;
