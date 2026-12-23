CREATE TABLE "achievement_facts" (
	"user_id" text,
	"kind" text,
	"item" text,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "achievement_facts_pkey" PRIMARY KEY("user_id","kind","item")
);
--> statement-breakpoint
CREATE TABLE "achievement_players" (
	"user_id" text PRIMARY KEY,
	"time_zone" text,
	"checked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "user_achievements" (
	"user_id" text,
	"achievement_id" text,
	"earned_at" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone,
	CONSTRAINT "user_achievements_pkey" PRIMARY KEY("user_id","achievement_id")
);
--> statement-breakpoint
ALTER TABLE "achievement_facts" ADD CONSTRAINT "achievement_facts_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "achievement_players" ADD CONSTRAINT "achievement_players_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_achievements" ADD CONSTRAINT "user_achievements_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;