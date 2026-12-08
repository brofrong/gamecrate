// Точка входа агента воркера: подхват контейнеров сессий и уборка установок
// прошлого запуска (Docker API), затем исходящее соединение с оркестратором. Запуск: `bun apps/agent/src/main.ts`
// с переменными окружения из config.ts и смонтированным сокетом Docker.
// AgentConfig.layer сначала читает окружение (WORKER_ID, WORKER_TOKEN, …), затем
// ждёт S3/PROFILE_KEY с главного (GET /agent/config, см. RemoteConfig.ts) —
// сеть/5xx/401 агент пережидает повтором, неверные данные ответа — ошибка при
// старте. Неверный формат PROFILE_KEY — тоже ошибка при старте (слой ProfileStore).
import { BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { AgentConfig } from "./config";
import { DockerClient } from "./DockerClient";
import { Installer } from "./Installer";
import { LogSink, loggerLayer } from "./logs/LogSink";
import { shipPreviousRun } from "./logs/previousRun";
import * as OrchestratorLink from "./OrchestratorLink";
import { prefixTemplatesLayer } from "./PrefixTemplate";
import { ProfileCommitter } from "./profile/ProfileCommitter";
import { ProfileStore } from "./profile/ProfileStore";
import { SessionSupervisor } from "./SessionSupervisor";
import { TunnelClient } from "./TunnelClient";
import { WorkerMonitor } from "./WorkerMonitor";

// Момент старта процесса — до сборки слоёв: граница «прошлый запуск / этот
// запуск» для хвоста Docker-журнала `cg-agent` (Task 7).
const startedAt = new Date();

// Хвост прошлого запуска агента (Task 7) — фоном, своим фибером в скоупе
// слоя: не задерживает подключение к оркестратору, нуждается в DockerClient
// (ниже) и LogSink (ещё ниже), поэтому ставится раньше обоих.
const previousRunLayer = Layer.effectDiscard(
  shipPreviousRun(startedAt).pipe(Effect.forkScoped),
);

const Agent = OrchestratorLink.layer.pipe(
  // Каналы тоннеля стрима к Selkies сессий (нужен тот же супервизор).
  Layer.provide(TunnelClient.layer),
  // По очереди, не параллельно: супервизор при старте убирает всех помощников
  // (`cg.helper`), а уборка установок сама запускает помощника очистки.
  Layer.provide(SessionSupervisor.layer),
  // Роль gamestore — установки; без неё Installer только отказывает.
  Layer.provide(Installer.layer),
  // Шаблоны префикса Proton — и супервизору (после сессии), и установщику.
  Layer.provide(prefixTemplatesLayer),
  // Один ProfileCommitter на супервизор, установщик и соединение с оркестратором.
  Layer.provideMerge(ProfileCommitter.layer),
  Layer.provide(ProfileStore.layer),
  Layer.provide(previousRunLayer),
  Layer.provide(DockerClient.layer),
  // Железо, версии и загрузка воркера для админки.
  Layer.provide(WorkerMonitor.layer),
  // Логи всех слоёв выше (включая fiber'ы, запущенные при их сборке) — в
  // буфер для отправки оркестратору: ставится сразу после AgentConfig, до
  // всего остального.
  Layer.provide(loggerLayer),
  Layer.provideMerge(LogSink.layer),
  Layer.provideMerge(AgentConfig.layer),
);

BunRuntime.runMain(Layer.launch(Agent));
