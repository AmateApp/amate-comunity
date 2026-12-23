CREATE TABLE "support_mail_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"mailbox_id" text NOT NULL,
	"payload" jsonb,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_try" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_mailboxes" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"address" text NOT NULL,
	"inbox_key" text NOT NULL,
	"credentials" text NOT NULL,
	"known_uids" text[] NOT NULL,
	"next_poll" timestamp with time zone DEFAULT now() NOT NULL,
	"poll_token" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"poll_error" boolean DEFAULT false NOT NULL,
	"send_error" boolean DEFAULT false NOT NULL,
	CONSTRAINT "support_mailboxes_workspace_id_unique" UNIQUE("workspace_id"),
	CONSTRAINT "support_mailboxes_inbox_key_unique" UNIQUE("inbox_key")
);
--> statement-breakpoint
ALTER TABLE "support_mail_messages" ADD CONSTRAINT "support_mail_messages_mailbox_id_support_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."support_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_mailboxes" ADD CONSTRAINT "support_mailboxes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_mail_message_due" ON "support_mail_messages" USING btree ("state","next_try");--> statement-breakpoint
CREATE INDEX "support_mail_message_mailbox" ON "support_mail_messages" USING btree ("mailbox_id");--> statement-breakpoint
CREATE INDEX "support_mailbox_due" ON "support_mailboxes" USING btree ("next_poll");