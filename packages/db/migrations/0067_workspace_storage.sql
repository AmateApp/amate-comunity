CREATE TABLE "storage_queue" (
	"workspace_id" text NOT NULL,
	"document_id" text NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"due" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storage_queue_workspace_id_document_id_pk" PRIMARY KEY("workspace_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_storage" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"bucket" text NOT NULL,
	"region" text NOT NULL,
	"credentials" text NOT NULL,
	"synced_at" timestamp with time zone,
	"failed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "storage_queue" ADD CONSTRAINT "storage_queue_workspace_id_workspace_storage_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace_storage"("workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_storage" ADD CONSTRAINT "workspace_storage_workspace_id_user_id_workspace_members_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "storage_queue_due_idx" ON "storage_queue" USING btree ("due");
--> statement-breakpoint
-- Each committed edit, including a collaboration or MCP write, supersedes
-- its previous pending export. The worker acknowledges only its generation.
CREATE FUNCTION enqueue_storage_export() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.scriba_memory_owner IS NULL AND EXISTS (
    SELECT 1 FROM workspace_storage WHERE workspace_id = NEW.workspace_id
  ) THEN
    INSERT INTO storage_queue (workspace_id, document_id, due)
      VALUES (NEW.workspace_id, NEW.id, now() + interval '3 seconds')
    ON CONFLICT (workspace_id, document_id) DO UPDATE SET
      generation = storage_queue.generation + 1, due = least(storage_queue.due, excluded.due);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER storage_export AFTER INSERT OR UPDATE OF
  title, parent_id, search_text, asset_bytes, deleted_at, purged_at, media_origins, skill_format
  ON documents FOR EACH ROW EXECUTE FUNCTION enqueue_storage_export();
