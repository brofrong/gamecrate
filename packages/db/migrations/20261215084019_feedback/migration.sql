CREATE TABLE "feedback" (
	"id" text PRIMARY KEY,
	"kind" text NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text,
	"app_id" integer,
	"answers" jsonb,
	"text" text,
	"page" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feedback_dismissals" (
	"user_id" text,
	"session_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_dismissals_pkey" PRIMARY KEY("user_id","session_id")
);
--> statement-breakpoint
CREATE TABLE "feedback_images" (
	"id" text PRIMARY KEY,
	"feedback_id" text NOT NULL,
	"position" integer NOT NULL,
	"slot" text NOT NULL,
	"bytes" bytea NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_survey_session_idx" ON "feedback" ("session_id") WHERE "kind" = 'survey';--> statement-breakpoint
CREATE INDEX "feedback_created_idx" ON "feedback" ("created_at");--> statement-breakpoint
CREATE INDEX "feedback_images_feedback_idx" ON "feedback_images" ("feedback_id");--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "feedback_dismissals" ADD CONSTRAINT "feedback_dismissals_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "feedback_images" ADD CONSTRAINT "feedback_images_feedback_id_feedback_id_fkey" FOREIGN KEY ("feedback_id") REFERENCES "feedback"("id") ON DELETE CASCADE;