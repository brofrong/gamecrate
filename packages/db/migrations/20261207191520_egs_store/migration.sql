CREATE SEQUENCE "public"."egs_app_id_seq" INCREMENT BY 1 MINVALUE 1800000000 MAXVALUE 1899999999 START WITH 1800000000 CACHE 1;--> statement-breakpoint
CREATE TABLE "egs_games" (
	"app_id" integer PRIMARY KEY,
	"app_name" text NOT NULL UNIQUE,
	"namespace" text NOT NULL,
	"catalog_item_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"developer" text,
	"cover_url" text,
	"hero_url" text,
	"build_version" text,
	"third_party" text,
	"blocked_reason" text,
	"catalog_fetched_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "egs_games_app_id_range" CHECK ("app_id" >= 1800000000 and "app_id" <= 1899999999)
);
--> statement-breakpoint
CREATE TABLE "epic_accounts" (
	"user_id" text PRIMARY KEY,
	"account_id" text NOT NULL UNIQUE,
	"display_name" text NOT NULL,
	"sealed" text NOT NULL,
	"refresh_expires_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'ok' NOT NULL,
	"synced_at" timestamp with time zone,
	"sync_requested_at" timestamp with time zone,
	"sync_error" text,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "epic_accounts_state_check" CHECK ("state" in ('ok', 'relink'))
);
--> statement-breakpoint
CREATE TABLE "epic_logins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" text NOT NULL,
	"state" text NOT NULL,
	"user_code" text,
	"verify_url" text,
	"reason" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "epic_logins_state_check" CHECK ("state" in ('pending', 'waiting', 'done', 'expired', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "epic_revocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"sealed" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "epic_logins_user_id_created_at_idx" ON "epic_logins" ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "egs_games" ADD CONSTRAINT "egs_games_app_id_games_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "games"("app_id");--> statement-breakpoint
ALTER TABLE "epic_accounts" ADD CONSTRAINT "epic_accounts_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "epic_logins" ADD CONSTRAINT "epic_logins_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;