// Общее, что `make` раздаёт швам надзора: сервисы агента, карта сессий и
// очередь отчётов. Швы получают отсюда только нужные поля (`Pick`), функции
// соседних швов — отдельными полями своего объекта зависимостей.
import type { AgentReport } from "@cg/rpc";
import type { Effect, Scope } from "effect";
import type { AgentConfig, AgentConfigValues } from "../config";
import type { DockerClient, DockerClientShape } from "../DockerClient";
import type { FreeSpaceShape } from "../DiskSpace";
import type { PrefixTemplatesShape } from "../PrefixTemplate";
import type { ProfileCommitter } from "../profile/ProfileCommitter";
import type { ProfileStore } from "../profile/ProfileStore";
import type { HostProbeShape } from "../WorkerMonitor";
import type { Session } from "./session";

/** Сервисы, на которых работают функции профиля и слоёв (их же использует установщик). */
export type AgentServices =
  AgentConfig | DockerClient | ProfileStore | ProfileCommitter;

export interface SupervisorBase {
  readonly config: AgentConfigValues;
  readonly docker: DockerClientShape;
  readonly probe: HostProbeShape;
  readonly freeSpace: FreeSpaceShape;
  readonly templates: PrefixTemplatesShape;
  /** Scope слоя: в него форкаются жизни сессий и фоновые уборки. */
  readonly scope: Scope.Scope;
  /** Адрес Selkies сессии для `postTokens`; тесты подставляют фейк. */
  readonly upstreamFor: (sessionId: string) => string;
  readonly withServices: <A, E>(
    effect: Effect.Effect<A, E, AgentServices>,
  ) => Effect.Effect<A, E>;
  readonly sessions: Map<string, Session>;
  readonly emit: (report: AgentReport) => Effect.Effect<void>;
}
