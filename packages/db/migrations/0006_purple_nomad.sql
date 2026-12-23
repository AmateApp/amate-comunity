CREATE TABLE "document_block_editors" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"block_id" text NOT NULL,
	"actor_key" text NOT NULL,
	"actor_kind" text NOT NULL,
	"user_id" text,
	"client_id" text,
	"name" text NOT NULL,
	"image" text,
	"before_markdown" text NOT NULL,
	"after_markdown" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"change_kind" text NOT NULL,
	"sequence" bigint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "block_editors_kind_check" CHECK ("document_block_editors"."actor_kind" in ('human', 'agent')),
	CONSTRAINT "block_editors_change_kind_check" CHECK ("document_block_editors"."change_kind" in ('content', 'format'))
);
--> statement-breakpoint
ALTER TABLE "document_block_editors" ADD CONSTRAINT "document_block_editors_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_block_editors" ADD CONSTRAINT "document_block_editors_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "block_editors_actor_idx" ON "document_block_editors" USING btree ("document_id","block_id","actor_key");--> statement-breakpoint
CREATE INDEX "block_editors_document_idx" ON "document_block_editors" USING btree ("document_id","sequence");