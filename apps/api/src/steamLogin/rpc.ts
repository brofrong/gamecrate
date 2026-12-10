// Steam QR-логин проводит оркестратор и сам обновляет строку `steam_logins`;
// api только заводит попытку и отдаёт её состояние на поллинг сайта.
import {
  CurrentUser,
  SteamLoginNotFound,
  SteamLoginRpcs,
  steamLoginReasons,
} from "@cg/rpc";
import type { SteamLoginView } from "@cg/rpc";
import { Clock, Duration, Effect } from "effect";
import * as SteamLoginRepo from "./SteamLoginRepo";

/**
 * `pending` дольше `PENDING_LIMIT` — оркестратор попытку не подхватил;
 * `waiting`/`scanned` без обновления дольше `STALE_LIMIT` — перестал вести
 * (его `QR_LOGIN_TIMEOUT` = 5 мин в
 * `apps/orchestrator/src/steamLogin/SteamLoginRunner.ts`, здесь с запасом). Строку не трогаем — её доведёт `failStale` оркестратора
 * при старте; только перестаём показывать вечное ожидание.
 */
const PENDING_LIMIT = Duration.seconds(60);
const STALE_LIMIT = Duration.minutes(6);

/**
 * `cancelled` — попытка вытеснена более новой — показывается как истёкшая без
 * причины: старая вкладка должна предложить «Показать новый код», а не сбой.
 */
const toView = (
  row: SteamLoginRepo.SteamLoginRow,
): Effect.Effect<SteamLoginView> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    switch (row.state) {
      case "pending":
        if (now - row.createdAt.getTime() > Duration.toMillis(PENDING_LIMIT)) {
          return {
            attemptId: row.id,
            status: "failed",
            qrUrl: null,
            reason: steamLoginReasons.steamError,
          };
        }
        return {
          attemptId: row.id,
          status: "waiting",
          qrUrl: null,
          reason: null,
        };
      case "cancelled":
        return {
          attemptId: row.id,
          status: "expired",
          qrUrl: null,
          reason: null,
        };
      case "waiting":
      case "scanned":
        if (now - row.updatedAt.getTime() > Duration.toMillis(STALE_LIMIT)) {
          return {
            attemptId: row.id,
            status: "failed",
            qrUrl: null,
            reason: steamLoginReasons.steamError,
          };
        }
        return {
          attemptId: row.id,
          status: row.state,
          qrUrl: row.qrUrl,
          reason: null,
        };
      default:
        return {
          attemptId: row.id,
          status: row.state,
          qrUrl: null,
          reason: row.error,
        };
    }
  });

export const SteamLoginRpcHandlers = SteamLoginRpcs.toLayer(
  Effect.succeed(
    SteamLoginRpcs.of({
      "steamLogin.start": () =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const attemptId = yield* SteamLoginRepo.start(current.id);
          return { attemptId };
        }),
      "steamLogin.status": ({ attemptId }) =>
        Effect.gen(function* () {
          const current = yield* CurrentUser;
          const row = yield* SteamLoginRepo.ownRow(current.id, attemptId);
          if (row === undefined) return yield* new SteamLoginNotFound();
          return yield* toView(row);
        }),
    }),
  ),
);
