CREATE TABLE "support_agents" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"name" text,
	"instructions" text DEFAULT '' NOT NULL,
	"model" text,
	"handoff_email" text,
	"kapso_customer" text,
	"phone_id" text,
	"phone_label" text,
	"webhook_id" text,
	"terms_version" text,
	"accepted_by" text,
	"accepted_at" timestamp with time zone,
	CONSTRAINT "support_agents_kapso_customer_unique" UNIQUE("kapso_customer"),
	CONSTRAINT "support_agents_phone_id_unique" UNIQUE("phone_id")
);
--> statement-breakpoint
CREATE TABLE "support_billing" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"plan_id" text DEFAULT 'free' NOT NULL,
	"quote_plan_id" text,
	"extra_seats" integer DEFAULT 0 NOT NULL,
	"country" text DEFAULT 'US' NOT NULL,
	"minor_per_usd" integer DEFAULT 100 NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"stripe_customer" text,
	"stripe_subscription" text,
	"status" text DEFAULT 'free' NOT NULL,
	"checkout_id" text,
	CONSTRAINT "support_billing_stripe_customer_unique" UNIQUE("stripe_customer"),
	CONSTRAINT "support_billing_stripe_subscription_unique" UNIQUE("stripe_subscription"),
	CONSTRAINT "support_seat_count" CHECK ("support_billing"."extra_seats" >= 0)
);
--> statement-breakpoint
CREATE TABLE "support_closures" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"customer" text,
	"subscription" text,
	"checkout_id" text,
	"phone_id" text,
	"webhook_id" text,
	"usage" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_inbox" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"phone_id" text NOT NULL,
	"recipient" text NOT NULL,
	"question" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_try" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_markets" (
	"country" text PRIMARY KEY NOT NULL,
	"currency" text NOT NULL,
	"minor_per_usd" integer NOT NULL,
	CONSTRAINT "support_market_rate" CHECK ("support_markets"."minor_per_usd" > 0)
);
--> statement-breakpoint
CREATE TABLE "support_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"monthly_cents" integer NOT NULL,
	"included_seats" integer NOT NULL,
	"seat_cents" integer NOT NULL,
	"storage_bytes" bigint NOT NULL,
	"monthly_budget_micros" bigint NOT NULL,
	"mcp" boolean NOT NULL,
	"whatsapp" boolean NOT NULL,
	CONSTRAINT "support_plan_limits" CHECK ("support_plans"."monthly_cents" >= 0 and "support_plans"."included_seats" >= 1 and "support_plans"."seat_cents" >= 0 and "support_plans"."storage_bytes" > 0 and "support_plans"."monthly_budget_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "support_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"markup_bps" integer NOT NULL,
	"default_model" text NOT NULL,
	"daily_pilot_micros" bigint NOT NULL,
	CONSTRAINT "support_policy_limits" CHECK ("support_policy"."markup_bps" between 0 and 100000 and "support_policy"."daily_pilot_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "support_storage" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"used_bytes" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_turns" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"channel" text NOT NULL,
	"visitor" text NOT NULL,
	"request_key" text NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'working' NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"charge_micros" bigint DEFAULT 0 NOT NULL,
	"generation_id" text,
	"customer" text,
	"report_after" timestamp with time zone DEFAULT now() NOT NULL,
	"reported_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "publication" text DEFAULT 'inherit' NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "asset_bytes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "support_agents" ADD CONSTRAINT "support_agents_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_billing" ADD CONSTRAINT "support_billing_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_billing" ADD CONSTRAINT "support_billing_plan_id_support_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."support_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_billing" ADD CONSTRAINT "support_billing_quote_plan_id_support_plans_id_fk" FOREIGN KEY ("quote_plan_id") REFERENCES "public"."support_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_inbox" ADD CONSTRAINT "support_inbox_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_storage" ADD CONSTRAINT "support_storage_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_turns" ADD CONSTRAINT "support_turns_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_inbox_queue" ON "support_inbox" USING btree ("state","next_try");--> statement-breakpoint
CREATE UNIQUE INDEX "support_turn_request" ON "support_turns" USING btree ("workspace_id","channel","visitor","request_key");--> statement-breakpoint
CREATE INDEX "support_turn_usage" ON "support_turns" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "support_turn_created" ON "support_turns" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_publication_valid" CHECK ("documents"."publication" IN ('inherit','public','private'));
--> statement-breakpoint
INSERT INTO support_plans (id, monthly_cents, included_seats, seat_cents, storage_bytes, monthly_budget_micros, mcp, whatsapp) VALUES
 ('free', 0, 3, 500, 52428800, 100000, false, false),
 ('team', 1900, 5, 500, 1073741824, 20000000, true, true),
 ('custom', 0, 10, 500, 5368709120, 50000000, true, true);
--> statement-breakpoint
INSERT INTO support_policy VALUES ('default', 2500, 'google/gemini-2.5-flash-lite', 150000);
--> statement-breakpoint
INSERT INTO support_markets VALUES ('US','usd',100), ('MX','mxn',1800), ('ES','eur',90), ('GB','gbp',80), ('CA','cad',140);
--> statement-breakpoint
-- Start at live roots, so dangling, cyclic and trashed subtrees never surface.
CREATE FUNCTION support_public_tree(w text)
RETURNS TABLE(document_id text, visible boolean) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE tree(id, visible) AS (
    SELECT id, publication = 'public' FROM documents WHERE workspace_id = w AND parent_id IS NULL AND deleted_at IS NULL AND purged_at IS NULL
    UNION ALL
    SELECT d.id, CASE WHEN d.publication = 'inherit' THEN t.visible ELSE d.publication = 'public' END
    FROM documents d JOIN tree t ON t.id = d.parent_id WHERE d.workspace_id = w AND d.deleted_at IS NULL AND d.purged_at IS NULL
  ) SELECT id, visible FROM tree;
$$;
--> statement-breakpoint
INSERT INTO support_storage SELECT workspace_id, sum(octet_length(title) + octet_length(search_text) + asset_bytes)
 FROM documents WHERE purged_at IS NULL GROUP BY workspace_id;
--> statement-breakpoint
-- The collaboration writer and web/MCP share this transaction boundary. Shrinks work even after a downgrade.
CREATE FUNCTION support_document_storage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delta bigint := 0; total bigint; quota bigint; w text;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.purged_at IS NULL THEN
    delta := -(octet_length(OLD.title)::bigint + octet_length(OLD.search_text) + OLD.asset_bytes);
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.purged_at IS NULL THEN
    delta := delta + octet_length(NEW.title) + octet_length(NEW.search_text) + NEW.asset_bytes;
  END IF;
  w := CASE WHEN TG_OP = 'DELETE' THEN OLD.workspace_id ELSE NEW.workspace_id END;
  IF delta = 0 OR NOT EXISTS (SELECT 1 FROM workspaces WHERE id = w) THEN RETURN NULL; END IF;
  INSERT INTO support_storage(workspace_id,used_bytes) VALUES (w,delta)
    ON CONFLICT (workspace_id) DO UPDATE SET used_bytes = support_storage.used_bytes + EXCLUDED.used_bytes RETURNING used_bytes INTO total;
  SELECT storage_bytes INTO STRICT quota FROM support_plans WHERE id = COALESCE((SELECT plan_id FROM support_billing WHERE workspace_id=w),'free');
  IF delta > 0 AND total > quota AND current_setting('amate.recount_storage',true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'Storage limit reached' USING ERRCODE='P4001'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER support_storage_write AFTER INSERT OR DELETE OR UPDATE OF title,search_text,asset_bytes,purged_at ON documents
 FOR EACH ROW EXECUTE FUNCTION support_document_storage();
--> statement-breakpoint
-- Knowledge revisions cross JS and PostgreSQL at millisecond precision. Two successive edits
-- must invalidate excerpts even if the writer timestamps both in the same millisecond.
CREATE FUNCTION support_advance_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.title,NEW.search_text) IS DISTINCT FROM (OLD.title,OLD.search_text) THEN
    NEW.updated_at := greatest(NEW.updated_at, date_trunc('milliseconds',OLD.updated_at) + interval '1 millisecond');
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER support_source_change BEFORE UPDATE OF title,search_text ON documents
 FOR EACH ROW EXECUTE FUNCTION support_advance_revision();
