CREATE TABLE "server_mail" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"credentials" text,
	"setup_hash" text,
	"expires_at" timestamp with time zone,
	CONSTRAINT "server_mail_singleton" CHECK ("server_mail"."id" = 1)
);
