CREATE TABLE "steam_libraries" (
	"user_id" text PRIMARY KEY,
	"steam_id" text NOT NULL,
	"collections" jsonb,
	"last_played" jsonb DEFAULT '{}' NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_games" ADD COLUMN "steam_last_played_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "steam_libraries" ADD CONSTRAINT "steam_libraries_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;