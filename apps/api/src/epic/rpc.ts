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
} from "@cg/rpc";
import { DateTime, Effect } from "effect";
import * as EpicLoginRepo from "./EpicLoginRepo";

/**
 * Строит `EpicLoginView` из строки попытки. Протухший `pending` (оркестратор
 * не ответил кодом устройства) уже переведён в `failed` с
 * `epicLoginRetryReason` самим `EpicLoginRepo.latest` (условный `UPDATE` в
 * БД, M1, «fix round 1») — здесь просто отображение текущей строки, без
 * собственной логики таймаута (раньше таймаут проверялся только здесь, не
 * трогая строку в БД — это и было недостатком, который правит M1).
 */
const toLoginView = (row: EpicLoginRepo.EpicLoginRow): EpicLoginView => ({
  status: row.state,
  userCode: row.userCode,
  verifyUrl: row.verifyUrl,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  reason: row.reason,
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
          const now = yield* DateTime.nowAsDate;
          const row = yield* EpicLoginRepo.latest(current.id, now);
          if (row === undefined) return yield* new EpicLoginNotFound();
          return toLoginView(row);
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
          // Нет аккаунта вовсе ИЛИ его нужно подключать заново (`relink`,
          // refresh-токен уже протух/отозван — синхронизировать нечем) — для
          // кнопки «Обновить» это то же самое «не привязан» (M5, «fix round
          // 1»): `EpicNotLinked` уже входит в набор ошибок `epic.refresh`.
          if (existing === undefined || existing.state !== "ok")
            return yield* new EpicNotLinked();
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
