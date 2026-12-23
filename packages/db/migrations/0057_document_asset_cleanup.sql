CREATE TABLE "asset_cleanup_files" (
	"prefix" text NOT NULL,
	"name" text NOT NULL,
	"version_id" text DEFAULT '' NOT NULL,
	"bytes" bigint NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_cleanup_files_prefix_name_version_id_pk" PRIMARY KEY("prefix","name","version_id")
);
--> statement-breakpoint
CREATE TABLE "asset_cleanup_jobs" (
	"prefix" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"document_id" text,
	"cursor" text,
	"listed" boolean DEFAULT false NOT NULL,
	"list_failures" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "asset_cleanup_files" ADD CONSTRAINT "asset_cleanup_files_prefix_asset_cleanup_jobs_prefix_fk" FOREIGN KEY ("prefix") REFERENCES "public"."asset_cleanup_jobs"("prefix") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_cleanup_files_due_idx" ON "asset_cleanup_files" USING btree ("prefix","next_attempt_at");--> statement-breakpoint
CREATE INDEX "asset_cleanup_due_idx" ON "asset_cleanup_jobs" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "asset_cleanup_workspace_idx" ON "asset_cleanup_jobs" USING btree ("workspace_id");
--> statement-breakpoint
-- Text stops counting at purge. Immutable media always counts against its origin,
-- including while listing, after a failed delete, and while a copy still uses it.
CREATE OR REPLACE FUNCTION support_document_storage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delta bigint := 0; total bigint; quota bigint; w text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    delta := -OLD.asset_bytes;
    IF OLD.purged_at IS NULL THEN
      delta := delta - octet_length(OLD.title) - octet_length(OLD.search_text);
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    delta := delta + NEW.asset_bytes;
    IF NEW.purged_at IS NULL THEN
      delta := delta + octet_length(NEW.title) + octet_length(NEW.search_text);
    END IF;
  END IF;
  w := CASE WHEN TG_OP = 'DELETE' THEN OLD.workspace_id ELSE NEW.workspace_id END;
  IF delta = 0 OR NOT EXISTS (SELECT 1 FROM workspaces WHERE id = w) THEN RETURN NULL; END IF;
  INSERT INTO support_storage(workspace_id, used_bytes) VALUES (w, delta)
    ON CONFLICT (workspace_id) DO UPDATE SET used_bytes = support_storage.used_bytes + EXCLUDED.used_bytes RETURNING used_bytes INTO total;
  IF delta > 0 AND current_setting('amate.recount_storage', true) IS DISTINCT FROM 'on' THEN
    SELECT storage_bytes INTO STRICT quota FROM support_plans WHERE id = COALESCE((SELECT plan_id FROM support_billing WHERE workspace_id = w), 'free');
    IF total > quota THEN RAISE EXCEPTION 'Storage limit reached' USING ERRCODE='P4001'; END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION purge_document_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind = 'page' THEN
    INSERT INTO asset_cleanup_jobs(prefix, workspace_id, document_id)
      VALUES ('images/' || NEW.workspace_id || '/' || NEW.id || '/', NEW.workspace_id, NEW.id)
      ON CONFLICT (prefix) DO NOTHING;
  END IF;

  DELETE FROM document_updates WHERE document_id = NEW.id;
  DELETE FROM document_snapshots WHERE document_id = NEW.id;
  DELETE FROM document_block_editors WHERE document_id = NEW.id;
  DELETE FROM document_applications WHERE document_id = NEW.id;
  DELETE FROM document_public_releases WHERE document_id = NEW.id;
  DELETE FROM document_comments WHERE document_id = NEW.id;
  DELETE FROM public_document_comments WHERE document_id = NEW.id;
  DELETE FROM document_tasks WHERE document_id = NEW.id;
  UPDATE document_tasks SET detail_document_id = NULL, revision = revision + 1 WHERE detail_document_id = NEW.id;
  DELETE FROM knowledge_chunks WHERE document_id = NEW.id;
  DELETE FROM knowledge_edges WHERE document_id = NEW.id;
  DELETE FROM knowledge_documents WHERE document_id = NEW.id;
  DELETE FROM document_favorites WHERE document_id = NEW.id;
  DELETE FROM document_shares WHERE document_id = NEW.id;
  DELETE FROM scriba_exchanges WHERE document_id = NEW.id;
  UPDATE workspaces SET home_document_id = NULL WHERE home_document_id = NEW.id;

  -- Reserve every operation ID. Only trash receipts can replay on a purged page.
  UPDATE operations SET result = '{}' WHERE document_id = NEW.id AND kind NOT IN ('delete', 'recover', 'purge');
  NEW.title := '';
  NEW.search_text := '';
  NEW.navigation_label := NULL;
  NEW.media_origins := NULL;
  NEW.publication := 'private';
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER document_purge BEFORE UPDATE OF purged_at ON documents
  FOR EACH ROW WHEN (NEW.purged_at IS NOT NULL) EXECUTE FUNCTION purge_document_content();
--> statement-breakpoint
-- Run the same cleanup for historical purges, including origins with no recorded
-- uploads. A successful complete provider listing reconciles their actual bytes.
UPDATE documents SET purged_at = purged_at WHERE purged_at IS NOT NULL;
--> statement-breakpoint
INSERT INTO support_storage(workspace_id, used_bytes)
  SELECT workspace_id, sum(asset_bytes + CASE WHEN purged_at IS NULL THEN octet_length(title)::bigint + octet_length(search_text) ELSE 0 END)
  FROM documents WHERE workspace_id IN (SELECT workspace_id FROM documents WHERE purged_at IS NOT NULL)
  GROUP BY workspace_id
  ON CONFLICT (workspace_id) DO UPDATE SET used_bytes = EXCLUDED.used_bytes;
