import { Db, userStreamSettings } from "@cg/db";
import {
  decodeStreamSettings,
  defaultStreamSettings,
  type StreamSettings,
} from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

/** Битая запись не ломает чтение: умолчания подставляются по отдельным полям. */
export const loadStreamSettings = (
  userId: string,
): Effect.Effect<StreamSettings, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ value: userStreamSettings.value })
      .from(userStreamSettings)
      .where(eq(userStreamSettings.userId, userId))
      .pipe(Effect.orDie);
    if (row === undefined) return defaultStreamSettings;
    return decodeStreamSettings(row.value);
  });

/** Значение уже проверено схемой RPC. */
export const saveStreamSettings = (
  userId: string,
  value: StreamSettings,
): Effect.Effect<StreamSettings, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    // Ровно поля схемы: лишние ключи payload в БД не попадают.
    const stored: StreamSettings = {
      quality: value.quality,
      bitrateMbps: value.bitrateMbps,
      resolution: value.resolution,
      debug: value.debug,
      menuTourSeen: value.menuTourSeen,
      localLayout: value.localLayout,
      fullscreenTutorialSeen: value.fullscreenTutorialSeen,
      browserCursor: value.browserCursor,
      windowMouseCapture: value.windowMouseCapture,
    };
    yield* db
      .insert(userStreamSettings)
      .values({ userId, value: stored })
      .onConflictDoUpdate({
        target: userStreamSettings.userId,
        set: { value: stored, updatedAt: new Date() },
      })
      .pipe(Effect.orDie);
    return stored;
  });
