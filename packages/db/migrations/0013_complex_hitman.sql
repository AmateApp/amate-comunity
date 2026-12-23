ALTER TABLE "workspaces" ADD COLUMN "branding" jsonb;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "branding_revision" integer DEFAULT 0 NOT NULL;