// Оркестратор читает эти настройки на лету, без перезапуска.
import { Db, settings } from "@cg/db";
import {
  defaultSessionSettings,
  SessionSettings,
  sessionSettingsKey,
  withSessionSettingsDefaults,
} from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Schema } from "effect";

const decodeSettings = Schema.decodeUnknownEffect(SessionSettings);

/**
 * Недостающие поля (запись прежней версии схемы) дополняются значениями по
 * умолчанию; запись, не прошедшая схему, целиком заменяется ими с предупреждением.
 */
export const loadSessionSettings: Effect.Effect<SessionSettings, never, Db> =
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, sessionSettingsKey))
      .pipe(Effect.orDie);
    if (row === undefined) return defaultSessionSettings;
    return yield* decodeSettings(withSessionSettingsDefaults(row.value)).pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning(
            "Stored session settings are invalid, using defaults",
            String(error),
          ),
          defaultSessionSettings,
        ),
      ),
    );
  });

export const saveSessionSettings = (
  value: SessionSettings,
): Effect.Effect<SessionSettings, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    // Ровно поля схемы: лишние ключи payload в БД не попадают.
    const stored: SessionSettings = {
      idleWarningMinutes: value.idleWarningMinutes,
      idleGraceMinutes: value.idleGraceMinutes,
      disconnectGraceMinutes: value.disconnectGraceMinutes,
      startTimeoutMinutes: value.startTimeoutMinutes,
      installTimeoutMinutes: value.installTimeoutMinutes,
      steamLoginTimeoutSeconds: value.steamLoginTimeoutSeconds,
      startDialogCeilingMinutes: value.startDialogCeilingMinutes,
    };
    yield* db
      .insert(settings)
      .values({ key: sessionSettingsKey, value: stored })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: stored, updatedAt: new Date() },
      })
      .pipe(Effect.orDie);
    return stored;
  });
