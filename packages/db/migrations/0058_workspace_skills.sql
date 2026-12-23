CREATE TABLE "skill_blobs" (
	"document_id" text NOT NULL,
	"hash" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	CONSTRAINT "skill_blobs_document_id_hash_pk" PRIMARY KEY("document_id","hash")
);
--> statement-breakpoint
CREATE TABLE "skill_projections" (
	"document_id" text PRIMARY KEY NOT NULL,
	"source_revision" text NOT NULL,
	"codec_version" integer NOT NULL,
	"hash" text NOT NULL,
	"raw" "bytea",
	"original_hash" text,
	"original_canonical" text,
	"metadata" jsonb NOT NULL,
	"diagnostics" jsonb NOT NULL,
	"links" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "content_revision" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "skill_enabled" boolean;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "skill_origin" jsonb;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "skill_format" text;--> statement-breakpoint
ALTER TABLE "skill_blobs" ADD CONSTRAINT "skill_blobs_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_projections" ADD CONSTRAINT "skill_projections_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_projections" ADD CONSTRAINT "skill_projections_document_id_original_hash_skill_blobs_document_id_hash_fk" FOREIGN KEY ("document_id","original_hash") REFERENCES "public"."skill_blobs"("document_id","hash") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_skills_idx" ON "documents" USING btree ("workspace_id") WHERE "documents"."skill_enabled" is not null;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_skill_kind" CHECK (("documents"."skill_enabled" is null or "documents"."kind" = 'folder') and ("documents"."skill_format" is null or ("documents"."kind" = 'page' and "documents"."skill_format" in ('markdown','code','binary'))));
--> statement-breakpoint
-- Raw text, immutable file bytes and the retained Yjs history of portable files
-- share the workspace storage quota. A reference to an original costs no second copy.
CREATE FUNCTION skill_storage_delta(w text, delta bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE total bigint; quota bigint;
BEGIN
  IF delta = 0 OR NOT EXISTS (SELECT FROM workspaces WHERE id=w) THEN RETURN; END IF;
  INSERT INTO support_storage(workspace_id,used_bytes) VALUES (w,delta)
    ON CONFLICT(workspace_id) DO UPDATE SET used_bytes=support_storage.used_bytes+EXCLUDED.used_bytes RETURNING used_bytes INTO total;
  IF delta > 0 THEN
    SELECT storage_bytes INTO STRICT quota FROM support_plans WHERE id=coalesce((SELECT plan_id FROM support_billing WHERE workspace_id=w),'free');
    IF total > quota THEN RAISE EXCEPTION 'Storage limit reached' USING ERRCODE='P4001'; END IF;
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION skill_file_storage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w text; delta bigint := 0;
BEGIN
  SELECT workspace_id INTO w FROM documents WHERE id=coalesce(NEW.document_id,OLD.document_id) AND skill_format IS NOT NULL;
  IF w IS NULL THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME='skill_blobs' THEN
    delta := coalesce(octet_length(NEW.bytes),0) - coalesce(octet_length(OLD.bytes),0);
  ELSIF TG_TABLE_NAME='skill_projections' THEN
    delta := coalesce(octet_length(NEW.raw),0) - coalesce(octet_length(OLD.raw),0);
  ELSIF TG_TABLE_NAME='document_snapshots' THEN
    delta := coalesce(octet_length(NEW.state)+octet_length(NEW.markdown),0) - coalesce(octet_length(OLD.state)+octet_length(OLD.markdown),0);
  ELSE
    delta := coalesce(octet_length(NEW.update),0) - coalesce(octet_length(OLD.update),0);
  END IF;
  PERFORM skill_storage_delta(w,delta);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER skill_blob_storage AFTER INSERT OR DELETE ON skill_blobs FOR EACH ROW EXECUTE FUNCTION skill_file_storage();
--> statement-breakpoint
CREATE TRIGGER skill_raw_storage AFTER INSERT OR UPDATE OR DELETE ON skill_projections FOR EACH ROW EXECUTE FUNCTION skill_file_storage();
--> statement-breakpoint
CREATE TRIGGER skill_history_storage AFTER INSERT OR UPDATE OR DELETE ON document_snapshots FOR EACH ROW EXECUTE FUNCTION skill_file_storage();
--> statement-breakpoint
CREATE TRIGGER skill_update_storage AFTER INSERT OR DELETE ON document_updates FOR EACH ROW EXECUTE FUNCTION skill_file_storage();
--> statement-breakpoint
CREATE FUNCTION adopt_skill_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM skill_storage_delta(NEW.workspace_id,
    coalesce((SELECT sum(octet_length(state)+octet_length(markdown)) FROM document_snapshots WHERE document_id=NEW.id),0)::bigint +
    coalesce((SELECT sum(octet_length(update)) FROM document_updates WHERE document_id=NEW.id),0)::bigint);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER adopt_skill_storage AFTER UPDATE OF skill_format ON documents FOR EACH ROW
  WHEN (OLD.skill_format IS NULL AND NEW.skill_format IS NOT NULL) EXECUTE FUNCTION adopt_skill_history();
--> statement-breakpoint
CREATE FUNCTION purge_skill_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM skill_projections WHERE document_id=NEW.id;
  DELETE FROM skill_blobs WHERE document_id=NEW.id;
  NEW.skill_origin := NULL;
  NEW.skill_enabled := NULL;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER purge_skill_resources BEFORE UPDATE OF purged_at ON documents FOR EACH ROW
  WHEN (OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL) EXECUTE FUNCTION purge_skill_file();
