ALTER TABLE "sessions" ADD COLUMN "reserved_worker_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "reserved_slot" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_reserved_worker_slot_idx" ON "sessions" ("reserved_worker_id","reserved_slot") WHERE "reserved_worker_id" is not null and "state" in ('queued', 'installing');--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_reserved_worker_id_workers_id_fkey" FOREIGN KEY ("reserved_worker_id") REFERENCES "workers"("id");