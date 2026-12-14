CREATE TABLE "session_state_marks" (
	"id" serial PRIMARY KEY,
	"session_id" text NOT NULL,
	"state" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "session_state_marks_session_at_idx" ON "session_state_marks" ("session_id","at");--> statement-breakpoint
ALTER TABLE "session_state_marks" ADD CONSTRAINT "session_state_marks_session_id_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE;