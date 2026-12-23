-- A template owns its captured file bytes independently of the source document.
CREATE FUNCTION skill_template_bytes(snapshot jsonb) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(sum(octet_length(node::text)),0)::bigint
  FROM jsonb_array_elements(snapshot->'nodes') AS node WHERE node->>'skillFormat' IS NOT NULL
$$;
--> statement-breakpoint
CREATE FUNCTION account_skill_template() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM skill_storage_delta(coalesce(NEW.workspace_id,OLD.workspace_id),
    coalesce(skill_template_bytes(NEW.snapshot),0)-coalesce(skill_template_bytes(OLD.snapshot),0));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER skill_template_storage AFTER INSERT OR UPDATE OF snapshot OR DELETE ON workspace_templates
  FOR EACH ROW EXECUTE FUNCTION account_skill_template();
--> statement-breakpoint
SELECT skill_storage_delta(workspace_id, sum(skill_template_bytes(snapshot))::bigint) FROM workspace_templates GROUP BY workspace_id;
--> statement-breakpoint
-- Direct removal (including cascades) and soft purge both release retained bytes.
CREATE FUNCTION remove_skill_content_before_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM skill_projections WHERE document_id=OLD.id;
  DELETE FROM skill_blobs WHERE document_id=OLD.id;
  DELETE FROM document_snapshots WHERE document_id=OLD.id;
  DELETE FROM document_updates WHERE document_id=OLD.id;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER remove_skill_content BEFORE DELETE ON documents FOR EACH ROW
  WHEN (OLD.skill_format IS NOT NULL) EXECUTE FUNCTION remove_skill_content_before_delete();

