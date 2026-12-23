ALTER TABLE "documents" ADD COLUMN "deletion_id" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "purged_at" timestamp with time zone;