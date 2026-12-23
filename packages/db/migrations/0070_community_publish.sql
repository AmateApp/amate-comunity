CREATE TABLE "community_releases" (
	"site_id" text NOT NULL,
	"document_id" text NOT NULL,
	"root_id" text NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"title" text NOT NULL,
	"markdown" text NOT NULL,
	"navigation_label" jsonb,
	"version" integer NOT NULL,
	CONSTRAINT "community_releases_site_id_document_id_pk" PRIMARY KEY("site_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "community_sites" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"target" text NOT NULL,
	"revision" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"logo" text,
	"home" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"comments" boolean DEFAULT false NOT NULL,
	"indexing" boolean DEFAULT false NOT NULL,
	"password_hash" text
);
--> statement-breakpoint
ALTER TABLE "public_document_comments" ADD COLUMN "site_id" text;--> statement-breakpoint
ALTER TABLE "community_releases" ADD CONSTRAINT "community_releases_site_id_community_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."community_sites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_releases" ADD CONSTRAINT "community_releases_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_releases" ADD CONSTRAINT "community_releases_root_id_documents_id_fk" FOREIGN KEY ("root_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_sites" ADD CONSTRAINT "community_sites_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_release_document" ON "community_releases" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "community_sites_destination" ON "community_sites" USING btree ("workspace_id","target");--> statement-breakpoint
ALTER TABLE "public_document_comments" ADD CONSTRAINT "public_document_comments_site_id_community_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."community_sites"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Restoring a page from trash must never restore a public copy. Moving an
-- inherited subtree out of a published group also revokes its grants.
CREATE FUNCTION revoke_community_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM community_sites WHERE workspace_id = OLD.workspace_id) THEN
    WITH RECURSIVE subtree(id) AS (
      SELECT NEW.id UNION SELECT d.id FROM documents d JOIN subtree s ON d.parent_id = s.id
    )
    DELETE FROM community_releases r WHERE r.document_id IN (SELECT id FROM subtree)
      AND (NEW.deleted_at IS NOT NULL OR NEW.purged_at IS NOT NULL OR NEW.scriba_memory_owner IS NOT NULL
        OR (NOT r.hidden AND r.root_id NOT IN (SELECT id FROM subtree)));
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER revoke_community_release AFTER UPDATE OF parent_id, deleted_at, purged_at, scriba_memory_owner ON documents
FOR EACH ROW WHEN (OLD.parent_id IS DISTINCT FROM NEW.parent_id OR NEW.deleted_at IS NOT NULL OR NEW.purged_at IS NOT NULL OR NEW.scriba_memory_owner IS NOT NULL)
EXECUTE FUNCTION revoke_community_release();
