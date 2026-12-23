ALTER TABLE "scriba_devices" ADD COLUMN "label" text DEFAULT 'Navegador' NOT NULL;--> statement-breakpoint
ALTER TABLE "scriba_devices" ADD COLUMN "session_key" text;--> statement-breakpoint
ALTER TABLE "scriba_devices" ADD COLUMN "revoked_at" timestamp with time zone;