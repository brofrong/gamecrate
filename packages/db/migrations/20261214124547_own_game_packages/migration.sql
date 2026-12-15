CREATE TABLE "own_game_copies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"version_id" uuid NOT NULL,
	"place" text NOT NULL,
	"state" text NOT NULL,
	"error" text,
	"writer_id" text,
	"space_bytes" bigint,
	"space_requested_at" timestamp with time zone,
	"space_granted_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "own_game_copies_version_place_key" UNIQUE("version_id","place")
);
--> statement-breakpoint
CREATE TABLE "own_game_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"app_id" integer NOT NULL,
	"seq" integer NOT NULL,
	"version" text NOT NULL,
	"object_key" text NOT NULL,
	"format" text NOT NULL,
	"file_name" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text,
	"command" text DEFAULT '' NOT NULL,
	"state" text NOT NULL,
	"s3_upload_id" text,
	"uploaded_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "own_game_versions_app_seq_key" UNIQUE("app_id","seq"),
	CONSTRAINT "own_game_versions_app_version_key" UNIQUE("app_id","version")
);
--> statement-breakpoint
ALTER TABLE "own_games" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "own_games" ADD COLUMN "controls" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "own_games" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "own_games" ADD COLUMN "cover" text;--> statement-breakpoint
ALTER TABLE "own_games" ADD COLUMN "header" text;--> statement-breakpoint
ALTER TABLE "own_games" ADD COLUMN "hero" text;--> statement-breakpoint
ALTER TABLE "own_games" ADD COLUMN "screenshots" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "own_games" ADD COLUMN "deleting_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "own_games" ALTER COLUMN "version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "own_game_copies" ADD CONSTRAINT "own_game_copies_version_id_own_game_versions_id_fkey" FOREIGN KEY ("version_id") REFERENCES "own_game_versions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "own_game_versions" ADD CONSTRAINT "own_game_versions_app_id_own_games_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "own_games"("app_id") ON DELETE CASCADE;