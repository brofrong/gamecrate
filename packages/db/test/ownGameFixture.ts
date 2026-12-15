// Игра «Из ящика» для тестов: строка `games`, `own_games` и готовая текущая версия.
import { Effect } from "effect";
import { Db } from "../src/Db";
import { nextOwnAppId } from "../src/ownGames";
import { games, ownGames, ownGameVersions } from "../src/schema";

export type OwnGameCard = Partial<
  Pick<
    typeof ownGames.$inferInsert,
    | "description"
    | "controls"
    | "source"
    | "cover"
    | "header"
    | "hero"
    | "screenshots"
  >
>;

/** Без `appId` берёт следующий свободный, без `version` — `"1"`. Возвращает appId. */
export const seedOwnGame = (opts: {
  readonly appId?: number;
  readonly slug: string;
  readonly name: string;
  readonly version?: string;
  readonly published?: boolean;
  readonly card?: OwnGameCard;
}): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const appId = opts.appId ?? (yield* nextOwnAppId());
    const version = opts.version ?? "1";
    const versionId = crypto.randomUUID();
    yield* db.insert(games).values({ appId, name: opts.name });
    yield* db.insert(ownGames).values({
      appId,
      slug: opts.slug,
      version,
      published: opts.published ?? false,
      ...opts.card,
    });
    yield* db.insert(ownGameVersions).values({
      id: versionId,
      appId,
      seq: 1,
      version,
      objectKey: `packages/${appId}/${versionId}.tar.gz`,
      format: "tar.gz",
      fileName: `${opts.slug}.tar.gz`,
      sizeBytes: 1024,
      sha256: "0".repeat(64),
      state: "ready",
      uploadedAt: new Date(),
    });
    return appId;
  }).pipe(Effect.orDie);
