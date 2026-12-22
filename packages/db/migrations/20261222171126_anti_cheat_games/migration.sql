CREATE TABLE "anti_cheat_games" (
	"store" text,
	"store_id" text,
	"anti_cheats" text[] NOT NULL,
	CONSTRAINT "anti_cheat_games_pkey" PRIMARY KEY("store","store_id")
);
