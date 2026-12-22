// Разбор `games.json` проекта AreWeAntiCheatYet: какие игры античит не пускает с Linux.
import { Schema } from "effect";

export type BlockedGame = {
  readonly store: "steam" | "epic";
  /** appid Steam или namespace Epic. */
  readonly storeId: string;
  readonly antiCheats: ReadonlyArray<string>;
};

export const AntiCheatEntries = Schema.Array(
  Schema.Struct({
    status: Schema.String,
    anticheats: Schema.Array(Schema.String),
    storeIds: Schema.Struct({
      steam: Schema.optional(Schema.String),
      epic: Schema.optional(Schema.Struct({ namespace: Schema.String })),
    }),
  }),
);

const blockedStatuses: ReadonlySet<string> = new Set(["Denied", "Broken"]);

/**
 * VAC на Linux работает, а PunkBuster не мешает одиночной игре: из-за них не предупреждаем.
 * Написание в списке гуляет — сравниваем в нижнем регистре.
 */
const harmless: ReadonlySet<string> = new Set([
  "vac",
  "valve anti-cheat",
  "punkbuster",
]);

export const blockedGames = (
  entries: typeof AntiCheatEntries.Type,
): ReadonlyArray<BlockedGame> => {
  const blocked = new Map<string, BlockedGame>();
  // Один id бывает у двух записей (переименованная игра): работает хоть одна — не предупреждаем.
  const playable = new Set<string>();
  for (const { status, anticheats, storeIds } of entries) {
    const names = anticheats.filter(
      (name) => !harmless.has(name.toLowerCase()),
    );
    const ids = [
      { store: "steam" as const, storeId: storeIds.steam },
      { store: "epic" as const, storeId: storeIds.epic?.namespace },
    ];
    for (const { store, storeId } of ids) {
      if (storeId === undefined || storeId === "") continue;
      const key = `${store}/${storeId}`;
      if (!blockedStatuses.has(status)) playable.add(key);
      else if (names.length > 0)
        blocked.set(key, { store, storeId, antiCheats: names });
    }
  }
  return [...blocked]
    .filter(([key]) => !playable.has(key))
    .map(([, game]) => game);
};
