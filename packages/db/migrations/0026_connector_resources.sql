DROP INDEX "support_ticket_source_provider";--> statement-breakpoint
ALTER TABLE "support_incident_connections" ADD COLUMN "other_targets" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "support_ticket_source_binding" ON "support_ticket_sources" USING btree ("workspace_id","binding");
--> statement-breakpoint
UPDATE support_workflows f SET channels = ARRAY(
  SELECT CASE WHEN n->'data'->>'kind'='channel' THEN n->'data'->>'channel'
    ELSE (n->'data'->>'provider') || ':' || (n->'data'->>'binding') END
  FROM jsonb_array_elements(f.graph->'nodes') WITH ORDINALITY AS items(n,position)
  WHERE n->'data'->>'kind' IN ('channel','ticketInput') ORDER BY position
) WHERE f.graph->'nodes' @> '[{"data":{"kind":"ticketInput"}}]'::jsonb;
