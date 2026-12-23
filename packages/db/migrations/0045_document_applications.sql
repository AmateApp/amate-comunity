CREATE TABLE "application_personal_state" (
	"version_id" text NOT NULL,
	"user_id" text NOT NULL,
	"value" text,
	CONSTRAINT "application_personal_state_version_id_user_id_pk" PRIMARY KEY("version_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "application_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"source" jsonb NOT NULL,
	"hash" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"source_id" text NOT NULL,
	"number" integer NOT NULL,
	"published_by" text,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_applications" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"block_id" text NOT NULL,
	"draft_id" text NOT NULL,
	"diagnostics" jsonb
);
--> statement-breakpoint
ALTER TABLE "application_personal_state" ADD CONSTRAINT "application_personal_state_version_id_application_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."application_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_personal_state" ADD CONSTRAINT "application_personal_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_sources" ADD CONSTRAINT "application_sources_application_id_document_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."document_applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_sources" ADD CONSTRAINT "application_sources_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_source_identity" ON "application_sources" USING btree ("application_id","id");--> statement-breakpoint
ALTER TABLE "application_versions" ADD CONSTRAINT "application_versions_published_by_user_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_versions" ADD CONSTRAINT "application_versions_application_id_source_id_application_sources_application_id_id_fk" FOREIGN KEY ("application_id","source_id") REFERENCES "public"."application_sources"("application_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_applications" ADD CONSTRAINT "document_applications_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_version_number" ON "application_versions" USING btree ("application_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "application_document_block" ON "document_applications" USING btree ("document_id","block_id");