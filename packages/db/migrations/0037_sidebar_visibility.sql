ALTER TABLE "documents" ADD COLUMN "starter_folder" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_sidebar_shortcuts" ADD COLUMN "pinned" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_sidebar_shortcuts" ADD COLUMN "hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Onboarding inserts its welcome page and guide folder 1 ms and 2 ms after the root.
-- Use the first snapshot so renames, edits and moves do not change the identification.
UPDATE documents AS folder SET starter_folder = true
FROM workspaces AS workspace
WHERE folder.workspace_id = workspace.id
  AND folder.kind = 'folder' AND folder.scriba_memory_entry IS NULL
  AND folder.created_by = workspace.created_by
  AND EXISTS (
    SELECT 1 FROM documents AS welcome
    JOIN document_snapshots AS snapshot ON snapshot.document_id = welcome.id AND snapshot.reason = 'created'
    WHERE welcome.workspace_id = folder.workspace_id AND welcome.kind = 'page'
      AND welcome.created_by = folder.created_by AND welcome.scriba_memory_entry IS NULL
      AND welcome.created_at = folder.created_at + interval '1 millisecond'
      AND snapshot.markdown LIKE E'%\n# Amate\n%'
  )
  AND EXISTS (
    SELECT 1 FROM documents AS guide
    WHERE guide.workspace_id = folder.workspace_id AND guide.kind = 'folder'
      AND guide.created_by = folder.created_by AND guide.scriba_memory_entry IS NULL
      AND guide.created_at = folder.created_at + interval '2 milliseconds'
  );
