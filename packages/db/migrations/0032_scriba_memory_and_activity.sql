ALTER TABLE "documents" ADD COLUMN "scriba_memory_owner" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "scriba_memory_entry" text;--> statement-breakpoint
ALTER TABLE "scriba_turns" ADD COLUMN "conversation_id" text DEFAULT 'default' NOT NULL;--> statement-breakpoint
ALTER TABLE "scriba_turns" ADD COLUMN "steps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "scriba_memory_membership_fk" FOREIGN KEY ("workspace_id","scriba_memory_owner") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scriba_memory_entry_idx" ON "documents" USING btree ("workspace_id","scriba_memory_owner","scriba_memory_entry") WHERE "documents"."scriba_memory_owner" is not null;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "scriba_memory_private" CHECK (("documents"."scriba_memory_owner" is null and "documents"."scriba_memory_entry" is null) or ("documents"."scriba_memory_owner" is not null and "documents"."scriba_memory_entry" is not null and "documents"."incident_only" and (("documents"."scriba_memory_entry" = 'folder' and "documents"."kind" = 'folder') or ("documents"."scriba_memory_entry" in ('guide', 'notes') and "documents"."kind" = 'page'))));
--> statement-breakpoint
-- Operation replays contain the page text. Remove them with the page, including on membership cascade.
ALTER TABLE "operations" DROP CONSTRAINT "operations_document_id_documents_id_fk", ADD CONSTRAINT "operations_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade;
