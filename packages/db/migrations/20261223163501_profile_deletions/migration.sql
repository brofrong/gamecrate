CREATE TABLE "profile_deletions" (
	"user_id" text PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retry_at" timestamp with time zone,
	"objects_deleted_at" timestamp with time zone
);
