ALTER TABLE "comment_reactions" DROP CONSTRAINT "comment_reactions_emoji_check";--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "pixel_avatar" text;--> statement-breakpoint
ALTER TABLE "comment_reactions" ADD CONSTRAINT "comment_reactions_emoji_check" CHECK ("comment_reactions"."emoji" !~ '[[:cntrl:][:space:]]' and char_length("comment_reactions"."emoji") between 1 and 32);