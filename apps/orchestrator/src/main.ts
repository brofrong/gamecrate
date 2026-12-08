// Точка входа оркестратора: миграции БД, затем ведение сессий (планировщик,
// события агентов, таймеры), HTTP-сервер на Bun (агенты на /agent) и
// внутренний relay стрима для api на RELAY_PORT.
import { Db, runMigrations } from "@cg/db";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Cause, DateTime, Effect, Layer, Redacted, Schedule } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { AgentHub } from "./AgentHub";
import * as CloudScaler from "./cloud/CloudScaler";
import { Selectel } from "./cloud/Selectel";
import { OrchestratorConfig } from "./config";
import { EpicClient } from "./epic/EpicClient";
import { EpicRunner } from "./epic/EpicRunner";
import { EpicTokens } from "./epic/EpicTokens";
import { GameDeleter } from "./GameDeleter";
import { HttpApp } from "./http";
import { InstallDispatcher } from "./InstallDispatcher";
import { QUEUE_REFRESH_INTERVAL, refreshQueue } from "./QueueSnapshot";
import { RelayServer } from "./relay";
import * as Scheduler from "./Scheduler";
import { SessionRunner } from "./SessionRunner";
import { SteamLoginRunner, SteamQr } from "./SteamLoginRunner";
import { SteamLoginSeeds } from "./SteamLoginSeeds";
import { Tunnels } from "./Tunnels";
import { WorkerAuth } from "./WorkerAuth";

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
 * `EpicClient` (Task 7) — чистый HTTP-клиент Epic, зависит только от
 * `FetchHttpClient`, как и `Selectel` выше. `EpicTokens` (Task 7/8) шифрует
 * refresh-токен тем же `SEED_KEY`, что `SteamLoginSeeds` (32 байта base64) —
 * ключ не связан с форматом Steam-посевов, совпадение самого секрета
 * допустимо и не обязательно.
 */
const EpicClientLayer = EpicClient.layer.pipe(Layer.provide(FetchHttpClient.layer));

const EpicTokensLayer = Layer.unwrap(
  OrchestratorConfig.useSync((config) =>
    EpicTokens.layer(Buffer.from(Redacted.value(config.seedKey), "base64")),
  ),
).pipe(Layer.provide(EpicClientLayer));

/**
 * Снимок места в очереди (каждые 5 с, спека 2026-11-10 §5); сбои прохода
 * логируются, как у планировщика.
 */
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
 * Фоновая работа: подписки на хаб, таймеры сессий, планировщик и снимок
 * очереди, установки и удаление игр, входы в Steam по QR, вход/синхронизации/
 * отзывы Epic (`EpicRunner`, Task 9), автомасштабирование облачных серверов
 * Selectel.
 */
const Sessions = Layer.mergeAll(
  SessionRunner.layer,
  Scheduler.layer,
  QueueSnapshot,
  InstallDispatcher.layer,
  GameDeleter.layer,
  SteamLoginRunner.layer.pipe(Layer.provide(SteamQr.live)),
  EpicRunner.layer.pipe(Layer.provide(EpicTokensLayer), Layer.provide(EpicClientLayer)),
  CloudScaler.layer,
);

// `Layer.provide(Sessions)` строит ведение сессий раньше HTTP-сервера: раннер,
// диспетчер установок и удаление игр подписаны на хаб до того, как подключится
// первый агент.
// Один AgentHub и один SteamLoginSeeds на всех: вход, полученный по QR
// (SteamLoginRunner), приложенный к запуску сессии/установки
// (Scheduler/InstallDispatcher) и очищенный принятым посеянным коммитом
// профиля (http.ts) — одна и та же строка `steam_login_seeds` (ключ `SEED_KEY`
// из конфига; Db и конфиг подаются ниже). WorkerAuth (токены серверов и
// фоновое отключение отозванных) — на том же хабе. Один Tunnels на оба
// сервера: relay ждёт канал, который агент открывает на публичном
// (/agent/tunnel/:tunnelId). Relay — на своём Bun-сервере (RELAY_PORT,
// только внутренняя сеть), не в роутере публичного.
const Server = Layer.mergeAll(
  HttpRouter.serve(HttpApp).pipe(Layer.provide(BunServer)),
  RelayServer,
).pipe(
  Layer.provide(Sessions),
  Layer.provide(SelectelLayer),
  // Задача 10 («Epic Games Store»): `Scheduler` и `InstallDispatcher` из
  // `Sessions` читают `EpicTokens` безусловно (не только `EpicRunner`, у
  // которого свой `Layer.provide` этого же слоя выше) — без него граф слоёв
  // не собрался бы.
  Layer.provide(EpicTokensLayer),
  Layer.provide(Tunnels.layer),
  Layer.provide(WorkerAuth.layer),
  Layer.provide(AgentHub.layer),
  Layer.provide(SteamLoginSeeds.layer),
  Layer.provide(Db.layer),
  Layer.provide(OrchestratorConfig.layer),
);

const main = Effect.gen(function* () {
  yield* runMigrations.pipe(Effect.provide(Db.layer));
  return yield* Layer.launch(Server);
});

BunRuntime.runMain(main);
