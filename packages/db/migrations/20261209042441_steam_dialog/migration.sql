ALTER TABLE "sessions" ADD COLUMN "steam_dialog_title" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "steam_dialog_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "steam_dialog_last" text;