ALTER TABLE "workspace_sidebar_shortcuts" ADD COLUMN "pinned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Previously each row meant "in More". Preserve the complementary pins for
-- customized layouts before changing the defaults for unconfigured accounts.
INSERT INTO workspace_sidebar_shortcuts (user_id, workspace_id, shortcut, pinned)
SELECT layout.user_id, layout.workspace_id, item.shortcut, true
FROM (SELECT DISTINCT user_id, workspace_id FROM workspace_sidebar_shortcuts) AS layout
CROSS JOIN (VALUES ('all'), ('members'), ('downloads'), ('studio'), ('import'), ('trash')) AS item(shortcut)
ON CONFLICT DO NOTHING;
