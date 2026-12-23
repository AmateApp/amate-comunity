CREATE TABLE "document_highlights" (
	"id" uuid PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"author" jsonb NOT NULL,
	"color" text NOT NULL,
	"annotation_revision" integer DEFAULT 1 NOT NULL,
	"segments" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "highlight_color" CHECK ("document_highlights"."color" ~ '^#[0-9A-Fa-f]{6}$'),
	CONSTRAINT "highlight_segments" CHECK (jsonb_array_length("document_highlights"."segments") > 0)
);
--> statement-breakpoint
CREATE TABLE "highlight_operations" (
	"actor_key" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"document_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"receipt" jsonb NOT NULL,
	CONSTRAINT "highlight_operations_actor_key_operation_id_pk" PRIMARY KEY("actor_key","operation_id")
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "annotations_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "scriba_turns" ADD COLUMN "highlight_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "document_highlights" ADD CONSTRAINT "document_highlights_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_highlights" ADD CONSTRAINT "document_highlights_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_operations" ADD CONSTRAINT "highlight_operations_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "highlights_active" ON "document_highlights" USING btree ("document_id","created_at","id") WHERE "document_highlights"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "highlight_ops_document" ON "highlight_operations" USING btree ("document_id");