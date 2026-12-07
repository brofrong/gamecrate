CREATE TABLE "logs" (
	"id" bigserial PRIMARY KEY,
	"at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"stream" text,
	"level" text NOT NULL,
	"message" text NOT NULL,
	"fields" jsonb,
	"worker_id" text,
	"session_id" text,
	"install_job_id" text,
	"cloud_server" text
);
--> statement-breakpoint
CREATE INDEX "logs_at_idx" ON "logs" ("at");--> statement-breakpoint
CREATE INDEX "logs_worker_at_idx" ON "logs" ("worker_id","at");--> statement-breakpoint
CREATE INDEX "logs_session_at_idx" ON "logs" ("session_id","at");--> statement-breakpoint
CREATE INDEX "logs_install_at_idx" ON "logs" ("install_job_id","at");--> statement-breakpoint
CREATE INDEX "logs_cloud_at_idx" ON "logs" ("cloud_server","at");