CREATE TABLE "shared_runtimes" (
	"app_id" integer,
	"build_id" text,
	"path" text NOT NULL UNIQUE,
	"size_bytes" bigint NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	CONSTRAINT "shared_runtimes_pkey" PRIMARY KEY("app_id","build_id")
);
--> statement-breakpoint
CREATE TABLE "shared_versions" (
	"id" text PRIMARY KEY,
	"app_id" integer NOT NULL,
	"build_id" text NOT NULL,
	"path" text NOT NULL UNIQUE,
	"size_bytes" bigint NOT NULL,
	"egs_catalog_build" text,
	"prefix_proton" text,
	"runtimes" jsonb DEFAULT '[]' NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"deleting_at" timestamp with time zone,
	"delete_error" text,
	CONSTRAINT "shared_versions_app_build_key" UNIQUE("app_id","build_id")
);
--> statement-breakpoint
ALTER TABLE "install_jobs" ADD COLUMN "library" text;--> statement-breakpoint
ALTER TABLE "install_jobs" ADD COLUMN "shared_space_bytes" bigint;--> statement-breakpoint
ALTER TABLE "install_jobs" ADD COLUMN "shared_granted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cloud_servers" ADD COLUMN "shared_library" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "shared_version_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "install_jobs_active_shared_app_idx" ON "install_jobs" ("app_id") WHERE "library" = 'shared' and "state" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "sessions_shared_version_idx" ON "sessions" ("shared_version_id","created_at");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_shared_version_id_shared_versions_id_fkey" FOREIGN KEY ("shared_version_id") REFERENCES "shared_versions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "shared_versions" ADD CONSTRAINT "shared_versions_app_id_games_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "games"("app_id");