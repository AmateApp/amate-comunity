ALTER TABLE "document_tasks" ADD COLUMN "tag_ids" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
UPDATE document_tasks SET tag_ids = ARRAY[COALESCE(priority_option, priority)]
WHERE deleted_at IS NULL AND (priority_option IS NOT NULL OR priority <> 'none');
--> statement-breakpoint
UPDATE workspaces SET task_labels = (COALESCE(task_labels, '{"statuses":{}}'::jsonb) - 'priorities') ||
  jsonb_build_object('tags', ('{"low":"Baja","medium":"Media","high":"Alta","urgent":"Urgente"}'::jsonb ||
    COALESCE(task_labels->'priorities', '{}'::jsonb)) - 'none');
