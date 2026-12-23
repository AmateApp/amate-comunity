-- Trash/restore preserves contributions. Purge erases quotes and CRDT anchors.
-- Keep non-content receipts to reserve operation IDs like purge_document_content.
CREATE FUNCTION purge_document_highlights() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM document_highlights WHERE document_id = NEW.id;
  NEW.annotations_revision := 0;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER highlight_purge BEFORE UPDATE OF purged_at ON documents
  FOR EACH ROW WHEN (NEW.purged_at IS NOT NULL) EXECUTE FUNCTION purge_document_highlights();
--> statement-breakpoint
-- Names and pictures may be redacted on account deletion. The identity cannot
-- change, even when an annotation is updated by a background repair.
CREATE FUNCTION check_highlight_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM documents WHERE id = NEW.document_id AND workspace_id = NEW.workspace_id
                   AND kind = 'page' AND deleted_at IS NULL AND purged_at IS NULL) THEN
      RAISE EXCEPTION 'Invalid highlight document';
    END IF;
  ELSIF (OLD.document_id, OLD.workspace_id, OLD.author - 'name' - 'image')
    IS DISTINCT FROM (NEW.document_id, NEW.workspace_id, NEW.author - 'name' - 'image') THEN
    RAISE EXCEPTION 'Immutable highlight origin';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER highlight_origin BEFORE INSERT OR UPDATE OF document_id, workspace_id, author ON document_highlights
  FOR EACH ROW EXECUTE FUNCTION check_highlight_origin();
