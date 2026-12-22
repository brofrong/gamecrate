CREATE TABLE "session_game_frames" (
	"session_id" text,
	"at" timestamp with time zone,
	"fps" real NOT NULL,
	"max_gap_ms" integer NOT NULL,
	CONSTRAINT "session_game_frames_pkey" PRIMARY KEY("session_id","at")
);
--> statement-breakpoint
CREATE TABLE "session_stream_points" (
	"session_id" text,
	"at" timestamp with time zone,
	"fps" real,
	"encoded_fps" real,
	"loss_percent" real,
	"rtt_ms" real,
	"jitter_ms" real,
	"decode_ms" real,
	"frames_dropped" real,
	"mbps" real,
	"gpu_percent" real,
	"cpu_percent" real,
	CONSTRAINT "session_stream_points_pkey" PRIMARY KEY("session_id","at")
);
--> statement-breakpoint
CREATE INDEX "session_game_frames_at_idx" ON "session_game_frames" ("at");--> statement-breakpoint
CREATE INDEX "session_stream_points_at_idx" ON "session_stream_points" ("at");--> statement-breakpoint
ALTER TABLE "session_game_frames" ADD CONSTRAINT "session_game_frames_session_id_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "session_stream_points" ADD CONSTRAINT "session_stream_points_session_id_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE;