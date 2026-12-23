// Точка входа оркестратора: миграции БД, затем ведение сессий (планировщик,
// события агентов, таймеры), HTTP-сервер на Bun (агенты на /agent) и
// внутренний relay стрима для api на RELAY_PORT.
import { Db, runMigrations } from "@cg/db";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Cause, DateTime, Effect, Layer, Redacted, Schedule } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { AgentHub } from "./agents/AgentHub";
import * as CloudScaler from "./cloud/CloudScaler";
import { Selectel } from "./cloud/Selectel";
import { OrchestratorConfig } from "./config";
import { EpicClient } from "./epic/EpicClient";
import { EpicRunner } from "./epic/EpicRunner";
import { EpicTokens } from "./epic/EpicTokens";
import { GameDeleter } from "./installs/GameDeleter";
import { HttpApp } from "./http";
import { InstallDispatcher } from "./installs/InstallDispatcher";
import { SharedLibrary } from "./installs/SharedLibrary";
import * as DbLogger from "./logs/DbLogger";
import * as LogPruner from "./logs/LogPruner";
import { OwnGamePlacer } from "./ownGames/OwnGamePlacer";
import { PackageLinks } from "./ownGames/PackageLinks";
import { ProfileEraser } from "./profiles/ProfileEraser";
import {
  QUEUE_REFRESH_INTERVAL,
  refreshQueue,
} from "./scheduler/QueueSnapshot";
import { RelayServer } from "./agents/relay";
import * as Scheduler from "./scheduler/Scheduler";
import { SessionRunner } from "./sessions/SessionRunner";
import { StreamAccessListener } from "./sessions/StreamAccess";
import { SteamLoginRunner, SteamQr } from "./steamLogin/SteamLoginRunner";
import { SteamLoginSeeds } from "./steamLogin/SteamLoginSeeds";
import { Tunnels } from "./agents/Tunnels";
import { WorkerAuth } from "./agents/WorkerAuth";

const BunServer = Layer.unwrap(
  OrchestratorConfig.useSync((config) =>
    BunHttpServer.layer({ port: config.port }),
  ),
);

/**
 * Клиент Selectel (`cloud/Selectel.ts`): без учётных данных (`config.selectel` — `None`) строит
 * «не настроен» — вызовы падают с `kind: "notConfigured"`, и `CloudScaler` просто не создаёт
 * серверов. `FetchHttpClient` — его единственная внешняя зависимость, не связанная с конфигом.
 */
const SelectelLayer = Layer.unwrap(
  OrchestratorConfig.useSync((config) =>
    Selectel.layer(config.selectel, config.selectelRegion),
  ),
).pipe(Layer.provide(FetchHttpClient.layer));

/**
 * `EpicTokens` шифрует refresh-токен тем же `SEED_KEY` (32 байта base64), что и
 * `SteamLoginSeeds`: ключ не связан с форматом Steam-посевов, общий секрет допустим.
 */
const EpicClientLayer = EpicClient.layer.pipe(
  Layer.provide(FetchHttpClient.layer),
);

const EpicTokensLayer = Layer.unwrap(
  OrchestratorConfig.useSync((config) =>
    EpicTokens.layer(Buffer.from(Redacted.value(config.seedKey), "base64")),
  ),
).pipe(Layer.provide(EpicClientLayer));

/** Снимок места в очереди; сбой прохода логируется и не останавливает цикл. */
const QueueSnapshot = Layer.effectDiscard(
  DateTime.nowAsDate.pipe(
    Effect.flatMap(refreshQueue),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logError("Queue snapshot refresh failed", Cause.pretty(cause)),
    ),
    Effect.repeat(Schedule.spaced(QUEUE_REFRESH_INTERVAL)),
    Effect.forkScoped,
  ),
);

/**
 * `provideMerge`, а не `mergeAll`: `LogPruner` строится поверх готового `DbLogger` и видит его
 * `CurrentLoggers`, иначе его строки в `logs` не попадали бы; экземпляр логгера при этом один.
 * Подаётся на всё дерево `Server`, чтобы через него логировали все фоновые слои.
 */
const Logging = LogPruner.layer.pipe(Layer.provideMerge(DbLogger.layer));

const Sessions = Layer.mergeAll(
  SessionRunner.layer,
  Scheduler.layer,
  QueueSnapshot,
  InstallDispatcher.layer,
  GameDeleter.layer,
  SharedLibrary.layer,
  OwnGamePlacer.layer.pipe(Layer.provide(PackageLinks.layer)),
  SteamLoginRunner.layer.pipe(Layer.provide(SteamQr.live)),
  EpicRunner.layer.pipe(
    Layer.provide(EpicTokensLayer),
    Layer.provide(EpicClientLayer),
  ),
  CloudScaler.layer,
  ProfileEraser.layer,
  StreamAccessListener.layer,
);

// `Layer.provide(Sessions)` строит ведение сессий раньше HTTP-сервера: подписчики хаба
// готовы до первого агента. Один AgentHub и один SteamLoginSeeds на всех: вход по QR,
// приложенный к запуску и очищенный посеянным коммитом профиля, — одна строка
// `steam_login_seeds`. Один Tunnels на оба сервера: relay ждёт канал, который агент открывает
// на публичном (/agent/tunnel/:tunnelId). Relay — на своём Bun-сервере (только внутренняя сеть).
const Server = Layer.mergeAll(
  HttpRouter.serve(HttpApp).pipe(Layer.provide(BunServer)),
  RelayServer,
).pipe(
  Layer.provide(Sessions),
  Layer.provide(SelectelLayer),
  // `Scheduler` и `InstallDispatcher` тоже требуют `EpicTokens`, не только `EpicRunner`.
  Layer.provide(EpicTokensLayer),
  Layer.provide(Tunnels.layer),
  Layer.provide(WorkerAuth.layer),
  Layer.provide(AgentHub.layer),
  Layer.provide(SteamLoginSeeds.layer),
  Layer.provide(Logging),
  Layer.provide(Db.layer),
  Layer.provide(OrchestratorConfig.layer),
);

const main = Effect.gen(function* () {
  yield* runMigrations.pipe(Effect.provide(Db.layer));
  return yield* Layer.launch(Server);
});

BunRuntime.runMain(main);
