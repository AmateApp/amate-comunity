CREATE TABLE "amber_steps" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"reserved_micros" bigint NOT NULL,
	"reserved_tokens" integer NOT NULL,
	"charge_micros" bigint,
	"tokens" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "amber_steps_amounts" CHECK ("amber_steps"."reserved_micros" > 0 and "amber_steps"."reserved_tokens" > 0
    and ("amber_steps"."tokens" is null) = ("amber_steps"."charge_micros" is null)
    and "amber_steps"."charge_micros" >= 0 and "amber_steps"."tokens" >= 0)
);
--> statement-breakpoint
CREATE INDEX "amber_steps_workspace_idx" ON "amber_steps" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "amber_steps_month_idx" ON "amber_steps" USING btree ("created_at");
--> statement-breakpoint
INSERT INTO support_plans (id, monthly_cents, included_seats, seat_cents, storage_bytes, monthly_budget_micros, mcp)
  VALUES ('pro', 700, 3, 0, 1073741824, 0, true);
--> statement-breakpoint
UPDATE support_plans SET seat_cents=0, mcp=true WHERE id='free';
--> statement-breakpoint
UPDATE support_plans SET storage_bytes=5368709120 WHERE id='team';
--> statement-breakpoint
-- Preserve prior month-to-date provider exposure when upgrading a running installation.
INSERT INTO amber_steps (id, workspace_id, reserved_micros, reserved_tokens, charge_micros, tokens, created_at)
SELECT id, workspace_id, charge_micros + reserved_micros, greatest(1, input_tokens + output_tokens),
  charge_micros + reserved_micros, input_tokens + output_tokens, created_at FROM ai_usage
WHERE charge_micros + reserved_micros > 0 AND created_at > now() - interval '32 days';
