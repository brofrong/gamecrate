// Нужен смонтированный сокет Docker. Сеть, 5xx и 401 от главного при получении
// S3/PROFILE_KEY агент пережидает повтором; неверные данные ответа и неверный
// формат PROFILE_KEY — ошибка при старте.
import { BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { AgentConfig } from "./config";
import { DockerClient } from "./DockerClient";
import { Installer } from "./Installer";
import { LogSink, loggerLayer } from "./logs/LogSink";
import { shipPreviousRun } from "./logs/previousRun";
import * as OrchestratorLink from "./OrchestratorLink";
import { OwnGamePlacer } from "./ownGames/OwnGamePlacer";
import { prefixTemplatesLayer } from "./PrefixTemplate";
import { ProfileCommitter } from "./profile/ProfileCommitter";
import { ProfileStore } from "./profile/ProfileStore";
import { SessionSupervisor } from "./SessionSupervisor";
import { SharedLibraryOps } from "./SharedLibraryOps";
import { steamToolsLayer } from "./SteamTools";
import { TunnelClient } from "./TunnelClient";
import { WorkerMonitor } from "./WorkerMonitor";

// До сборки слоёв: граница «прошлый запуск / этот» в журнале Docker `cg-agent`.
const startedAt = new Date();

// Фоном, чтобы не задерживать подключение к оркестратору; нужны DockerClient и
// LogSink, поэтому стоит в цепочке раньше обоих.
const previousRunLayer = Layer.effectDiscard(
  shipPreviousRun(startedAt).pipe(Effect.forkScoped),
);

const Agent = OrchestratorLink.layer.pipe(
  Layer.merge(steamToolsLayer),
  // Тоннелю нужен тот же супервизор.
  Layer.provide(TunnelClient.layer),
  // По очереди, не параллельно: супервизор при старте убирает всех помощников
  // (`cg.helper`), а уборка установок сама запускает помощника очистки.
  Layer.provide(SessionSupervisor.layer),
  // Без роли gamestore Installer только отказывает.
  Layer.provide(Installer.layer),
  Layer.provide(SharedLibraryOps.layer),
  Layer.provide(OwnGamePlacer.layer),
  Layer.provide(prefixTemplatesLayer),
  // Один ProfileCommitter на супервизор, установщик и соединение с оркестратором.
  Layer.provideMerge(ProfileCommitter.layer),
  Layer.provide(ProfileStore.layer),
  Layer.provide(previousRunLayer),
  Layer.provide(DockerClient.layer),
  Layer.provide(WorkerMonitor.layer),
  // Сразу после AgentConfig, чтобы в буфер попали логи всех слоёв выше,
  // включая fiber'ы, запущенные при их сборке.
  Layer.provide(loggerLayer),
  Layer.provideMerge(LogSink.layer),
  Layer.provideMerge(AgentConfig.layer),
);

BunRuntime.runMain(Layer.launch(Agent));
