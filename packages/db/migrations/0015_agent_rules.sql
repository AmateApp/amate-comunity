ALTER TABLE "support_agents" ADD COLUMN "rules" text[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
UPDATE "support_agents" SET "rules" = ARRAY["instructions"] WHERE "instructions" <> '';
