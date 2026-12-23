-- Keep switches the member turned off as entries in More workspace tools.
DELETE FROM "workspace_sidebar_shortcuts" WHERE NOT "hidden";--> statement-breakpoint
ALTER TABLE "workspace_sidebar_shortcuts" DROP COLUMN "pinned";--> statement-breakpoint
ALTER TABLE "workspace_sidebar_shortcuts" DROP COLUMN "hidden";
