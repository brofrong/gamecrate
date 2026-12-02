CREATE TABLE "cloud_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" text NOT NULL UNIQUE,
	"worker_id" text UNIQUE,
	"state" text NOT NULL,
	"os_server_id" text,
	"volume_id" text,
	"floating_ip_id" text,
	"public_ip" text,
	"image_id" text NOT NULL,
	"flavor_id" text NOT NULL,
	"error" text,
	"delete_requested_at" timestamp with time zone,
	"draining_at" timestamp with time zone,
	"active_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"deleting_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cloud_servers" ADD CONSTRAINT "cloud_servers_worker_id_workers_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id");