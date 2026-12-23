ALTER TABLE "notifications" ADD COLUMN "origin_user_id" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "origin_client_id" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_origin_user_id_user_id_fk" FOREIGN KEY ("origin_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;