CREATE TABLE "comment_reactions" (
	"comment_id" text NOT NULL,
	"actor_key" text NOT NULL,
	"emoji" text NOT NULL,
	"user_id" text,
	CONSTRAINT "comment_reactions_comment_id_actor_key_emoji_pk" PRIMARY KEY("comment_id","actor_key","emoji"),
	CONSTRAINT "comment_reactions_emoji_check" CHECK ("comment_reactions"."emoji" in ('👍', '❤️', '🎉', '👀'))
);
--> statement-breakpoint
CREATE TABLE "document_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"sequence" bigserial NOT NULL,
	"document_id" text NOT NULL,
	"parent_id" text,
	"root_id" text,
	"depth" integer DEFAULT 0 NOT NULL,
	"reply_count" integer DEFAULT 0 NOT NULL,
	"actor_key" text NOT NULL,
	"actor_kind" text NOT NULL,
	"user_id" text,
	"client_id" text,
	"name" text NOT NULL,
	"image" text,
	"reply_to" text,
	"body" text NOT NULL,
	"mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "comments_actor_kind_check" CHECK ("document_comments"."actor_kind" in ('human', 'agent')),
	CONSTRAINT "comments_thread_check" CHECK (("document_comments"."parent_id" is null and "document_comments"."root_id" is null and "document_comments"."depth" = 0) or ("document_comments"."parent_id" is not null and "document_comments"."root_id" is not null and "document_comments"."depth" > 0))
);
--> statement-breakpoint
ALTER TABLE "comment_reactions" ADD CONSTRAINT "comment_reactions_comment_id_document_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."document_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_reactions" ADD CONSTRAINT "comment_reactions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_comments" ADD CONSTRAINT "document_comments_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_comments" ADD CONSTRAINT "document_comments_parent_id_document_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."document_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_comments" ADD CONSTRAINT "document_comments_root_id_document_comments_id_fk" FOREIGN KEY ("root_id") REFERENCES "public"."document_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_comments" ADD CONSTRAINT "document_comments_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comments_sequence_idx" ON "document_comments" USING btree ("sequence");--> statement-breakpoint
CREATE INDEX "comments_page_idx" ON "document_comments" USING btree ("document_id","root_id","sequence");