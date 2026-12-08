CREATE TABLE "session_guests" (
	"id" text PRIMARY KEY,
	"session_id" text NOT NULL,
	"name" text NOT NULL,
	"secret_hash" text NOT NULL,
	"stream_token" text NOT NULL UNIQUE,
	"slot" integer,
	"mk_control" boolean DEFAULT false NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"kicked_at" timestamp with time zone,
	CONSTRAINT "session_guests_slot_range" CHECK ("slot" is null or ("slot" >= 2 and "slot" <= 4))
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "stream_token" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "share_code" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "access_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "access_applied_version" integer;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "stream_protected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_share_code_key" UNIQUE("share_code");--> statement-breakpoint
CREATE UNIQUE INDEX "session_guests_slot_idx" ON "session_guests" ("session_id","slot") WHERE "slot" is not null and "kicked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "session_guests_mk_idx" ON "session_guests" ("session_id") WHERE "mk_control" and "kicked_at" is null;--> statement-breakpoint
CREATE INDEX "session_guests_session_idx" ON "session_guests" ("session_id");--> statement-breakpoint
ALTER TABLE "session_guests" ADD CONSTRAINT "session_guests_session_id_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE;