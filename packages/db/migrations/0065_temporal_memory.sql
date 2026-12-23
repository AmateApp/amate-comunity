CREATE TABLE "document_temporal_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"topic_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"previous_id" uuid,
	"kind" text NOT NULL,
	"value" text,
	"reason" text,
	"valid_from" date NOT NULL,
	"valid_until" date,
	"recorded_at" timestamp (3) with time zone NOT NULL,
	"time_zone" text NOT NULL,
	"revision" integer NOT NULL,
	"author_id" text,
	"block_id" text NOT NULL,
	"block_hash" text NOT NULL,
	"section_id" text,
	"content_revision" text NOT NULL,
	"quote" text NOT NULL,
	"quote_start" integer NOT NULL,
	"operation_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	CONSTRAINT "temporal_interval" CHECK ("document_temporal_events"."valid_until" is null or ("document_temporal_events"."value" is not null and "document_temporal_events"."valid_until" > "document_temporal_events"."valid_from")),
	CONSTRAINT "temporal_event_kind" CHECK (("document_temporal_events"."kind" = 'correct' and "document_temporal_events"."previous_id" is not null and "document_temporal_events"."previous_id" <> "document_temporal_events"."id" and "document_temporal_events"."reason" is not null)
    or ("document_temporal_events"."previous_id" is null and "document_temporal_events"."entry_id" = "document_temporal_events"."id" and (("document_temporal_events"."kind" = 'set' and "document_temporal_events"."value" is not null) or ("document_temporal_events"."kind" = 'end' and "document_temporal_events"."value" is null)))),
	CONSTRAINT "temporal_text_limits" CHECK (length("document_temporal_events"."quote") between 1 and 600 and length("document_temporal_events"."value") between 1 and 500 and length("document_temporal_events"."reason") between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "document_temporal_topics" (
	"id" uuid PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"name" text NOT NULL,
	"normalized" text NOT NULL,
	CONSTRAINT "temporal_topic_length" CHECK (length("document_temporal_topics"."name") between 1 and 120)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "temporal_entry_source" ON "document_temporal_events" USING btree ("topic_id","entry_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "temporal_correction_once" ON "document_temporal_events" USING btree ("previous_id");--> statement-breakpoint
CREATE UNIQUE INDEX "temporal_topic_revision" ON "document_temporal_events" USING btree ("topic_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "temporal_operation" ON "document_temporal_events" USING btree ("author_id","operation_id");--> statement-breakpoint
CREATE INDEX "temporal_document_cut" ON "document_temporal_events" USING btree ("document_id","recorded_at");--> statement-breakpoint
CREATE INDEX "temporal_topic_day" ON "document_temporal_events" USING btree ("topic_id","valid_from","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "temporal_topic_name" ON "document_temporal_topics" USING btree ("document_id","normalized");--> statement-breakpoint
CREATE UNIQUE INDEX "temporal_topic_source" ON "document_temporal_topics" USING btree ("document_id","id");--> statement-breakpoint
ALTER TABLE "document_temporal_events" ADD CONSTRAINT "document_temporal_events_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_temporal_events" ADD CONSTRAINT "temporal_event_topic" FOREIGN KEY ("document_id","topic_id") REFERENCES "public"."document_temporal_topics"("document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_temporal_events" ADD CONSTRAINT "temporal_previous_entry" FOREIGN KEY ("topic_id","entry_id","previous_id") REFERENCES "public"."document_temporal_events"("topic_id","entry_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_temporal_topics" ADD CONSTRAINT "document_temporal_topics_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Purge is a soft operation in Amate. Delete before removing the parent as
-- well, so storage can still resolve its workspace during a direct delete.
CREATE FUNCTION purge_temporal_memory() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM document_temporal_topics WHERE document_id = OLD.id;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER temporal_purge BEFORE UPDATE OF purged_at ON documents
  FOR EACH ROW WHEN (NEW.purged_at IS NOT NULL) EXECUTE FUNCTION purge_temporal_memory();
--> statement-breakpoint
CREATE TRIGGER temporal_delete BEFORE DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION purge_temporal_memory();
--> statement-breakpoint
-- Use the existing atomic quota check. Charge user text only once per
-- retained row. Author deletion changes no metered field.
CREATE FUNCTION temporal_storage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w text; bytes bigint; data jsonb;
BEGIN
  data := CASE WHEN TG_OP = 'INSERT' THEN to_jsonb(NEW) ELSE to_jsonb(OLD) END;
  SELECT workspace_id INTO w FROM documents WHERE id = data->>'document_id';
  bytes := octet_length(coalesce(data->>'name','')) + octet_length(coalesce(data->>'quote',''))
         + octet_length(coalesce(data->>'value','')) + octet_length(coalesce(data->>'reason',''));
  PERFORM skill_storage_delta(w, CASE WHEN TG_OP = 'INSERT' THEN bytes ELSE -bytes END);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER temporal_topic_bytes AFTER INSERT OR DELETE ON document_temporal_topics
  FOR EACH ROW EXECUTE FUNCTION temporal_storage();
--> statement-breakpoint
CREATE TRIGGER temporal_event_bytes AFTER INSERT OR DELETE ON document_temporal_events
  FOR EACH ROW EXECUTE FUNCTION temporal_storage();
