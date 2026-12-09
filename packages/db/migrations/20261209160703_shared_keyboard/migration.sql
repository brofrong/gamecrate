ALTER TABLE "session_guests" ADD COLUMN "kb_control" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "stream_shared_keyboard" boolean DEFAULT false NOT NULL;