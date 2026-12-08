// Обработчики группы `epic.*` (привязка и статус аккаунта Epic Games, экран
// настроек аккаунта, план «Epic Games Store», задача 12): по образцу
// `steamLogin/rpc.ts`, но без `attemptId` — у пользователя не больше одной
// попытки одновременно (`EpicLoginRepo`). API никогда не ходит в Epic по
// сети напрямую — это делает только оркестратор (задача 9); здесь только
// состояние в БД.
import { loadEgsSettings } from "@cg/db";
import {
  CurrentUser,
  type EpicAccountView,
  EpicDisabled,
  type EpicLoginView,
  EpicNotLinked,
  EpicLoginNotFound,
  EpicRpcs,
  epicLoginRetryReason,
} from "@cg/rpc";
import { Clock, DateTime, Duration, Effect } from "effect";
import * as EpicLoginRepo from "./EpicLoginRepo";

/** Попытка висит в `pending` дольше этого — оркестратор не ответил кодом (как `PENDING_LIMIT` у Steam). */
const PENDING_LIMIT = Duration.seconds(60);

/**
 * Строит `EpicLoginView` из строки попытки: `pending` старше `PENDING_LIMIT`
 * показывается как `failed` с `epicLoginRetryReason` (оркестратор не ответил
 * кодом устройства) — только во view, саму строку в БД не трогает (решение
 * задачи 12, см. `toView` в `steamLogin/rpc.ts`).
 */
const toLoginView = (
  row: EpicLoginRepo.EpicLoginRow,
): Effect.Effect<EpicLoginView> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (
      row.state === "pending" &&
      now - row.createdAt.getTime() > Duration.toMillis(PENDING_LIMIT)
    ) {
      return {
        status: "failed",
        userCode: null,
        verifyUrl: null,
        expiresAt: null,
        reason: epicLoginRetryReason,
      };
    }
    return {
      status: row.state,
      userCode: row.userCode,
      verifyUrl: row.verifyUrl,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      reason: row.reason,
    };
  });

const toAccountView = (row: EpicLoginRepo.EpicAccountRow): EpicAccountView => ({
  displayName: row.displayName,
  state: row.state,
  syncedAt: row.syncedAt?.toISOString() ?? null,
  syncing: row.syncRequestedAt !== null,
});

export const EpicRpcHandlers = EpicRpcs.toLayer(
  Effect.succeed(
    EpicRpcs.of({
      "epic.status": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const settings = yield* loadEgsSettings;
          const row = yield* EpicLoginRepo.account(current.id);
          return {
            enabled: settings.enabled,
            account: row === undefined ? null : toAccountView(row),
          };
        }),
      "epic.linkStart": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const settings = yield* loadEgsSettings;
          if (!settings.enabled) return yield* new EpicDisabled();
          yield* EpicLoginRepo.start(current.id);
          return {
            status: "pending",
            userCode: null,
            verifyUrl: null,
            expiresAt: null,
            reason: null,
          } as const;
        }),
      "epic.linkStatus": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const row = yield* EpicLoginRepo.latest(current.id);
          if (row === undefined) return yield* new EpicLoginNotFound();
          return yield* toLoginView(row);
        }),
      "epic.linkCancel": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          yield* EpicLoginRepo.cancel(current.id);
        }),
      "epic.unlink": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          yield* EpicLoginRepo.unlink(current.id);
        }),
      "epic.refresh": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const settings = yield* loadEgsSettings;
          if (!settings.enabled) return yield* new EpicDisabled();
          const existing = yield* EpicLoginRepo.account(current.id);
          if (existing === undefined) return yield* new EpicNotLinked();
          const now = yield* DateTime.nowAsDate;
          yield* EpicLoginRepo.requestRefresh(current.id, now);
          const refreshed = yield* EpicLoginRepo.account(current.id);
          return {
            enabled: settings.enabled,
            account: refreshed === undefined ? null : toAccountView(refreshed),
          };
        }),
    }),
  ),
);
