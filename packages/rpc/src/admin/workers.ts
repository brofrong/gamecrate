// Серверы-воркеры в админке (`admin.workers.*`).
import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import {
  AgentRoles,
  WorkerHardware,
  WorkerStats,
  WorkerVersions,
} from "../agent";
import { AdminSession } from "./sessions";

/** Воркер считается online, если снимок загрузки (`WorkerStats`) младше этого порога. */
export const WORKER_ONLINE_MS = 20_000;

/**
 * Воркер для админки: снимок железа, версий и загрузки и активные сессии на
 * нём. `online` — есть свежий снимок загрузки (`WORKER_ONLINE_MS`).
 * `regionId: null` — регион ещё не привязан. `lastSeenAt` — время снимка загрузки, без снимков — последнее
 * подключение агента, иначе `null`. `enrolled` — код уже обменян на
 * постоянный токен и токен не отозван; `pendingCode` — есть не истёкший код
 * подключения. Сервер, которому код ещё не заводили, — `enrolled: false`,
 * `pendingCode: null`. `cloud` — воркер облачного сервера Selectel (среди
 * «живых» строк `cloud_servers`).
 */
export const AdminWorker = Schema.Struct({
  id: Schema.String,
  publicIp: Schema.String,
  slots: Schema.Int,
  roles: AgentRoles,
  online: Schema.Boolean,
  lastSeenAt: Schema.NullOr(Schema.String),
  draining: Schema.Boolean,
  classId: Schema.NullOr(Schema.String),
  regionId: Schema.NullOr(Schema.String),
  enrolled: Schema.Boolean,
  pendingCode: Schema.NullOr(Schema.Struct({ expiresAt: Schema.String })),
  hardware: Schema.NullOr(WorkerHardware),
  versions: Schema.NullOr(WorkerVersions),
  stats: Schema.NullOr(WorkerStats),
  sessions: Schema.Array(AdminSession),
  cloud: Schema.Boolean,
});
export type AdminWorker = typeof AdminWorker.Type;

export const workersRpcs = {
  // Все воркеры по `id`, с активными сессиями на каждом.
  list: Rpc.make("admin.workers.list", { success: Schema.Array(AdminWorker) }),
  // Обслуживание воркера: уже идущие сессии и установки не трогает; нет
  // воркера — `false`.
  setDraining: Rpc.make("admin.workers.setDraining", {
    payload: Schema.Struct({
      workerId: Schema.String,
      draining: Schema.Boolean,
    }),
    success: Schema.Boolean,
  }),
  // `classId: null` — без класса, такой воркер сессий не берёт; нет воркера —
  // `false`.
  setClass: Rpc.make("admin.workers.setClass", {
    payload: Schema.Struct({
      workerId: Schema.String,
      classId: Schema.NullOr(Schema.String),
    }),
    success: Schema.Boolean,
  }),
  // Завести сервер и одноразовый код подключения на 24 часа. Региона нет
  // (или `regionId` не uuid) — `"regionNotFound"`, id не по
  // `WORKER_ID_PATTERN` — `"invalid"`.
  create: Rpc.make("admin.workers.create", {
    payload: Schema.Struct({ id: Schema.String, regionId: Schema.String }),
    success: Schema.Union([
      Schema.Struct({ code: Schema.String, expiresAt: Schema.String }),
      Schema.Literals(["idTaken", "invalid", "regionNotFound"]),
    ]),
  }),
  // Новый код подключения; текущий токен действует, пока код не обменяли.
  issueCode: Rpc.make("admin.workers.issueCode", {
    payload: Schema.Struct({ workerId: Schema.String }),
    success: Schema.Union([
      Schema.Struct({ code: Schema.String, expiresAt: Schema.String }),
      Schema.Literal("notFound"),
    ]),
  }),
  // Отозвать токен и код подключения; нет учётных данных сервера — `false`.
  revoke: Rpc.make("admin.workers.revoke", {
    payload: Schema.Struct({ workerId: Schema.String }),
    success: Schema.Boolean,
  }),
  // `regionId: null` — без региона; нет сервера или региона — `false`.
  setRegion: Rpc.make("admin.workers.setRegion", {
    payload: Schema.Struct({
      workerId: Schema.String,
      regionId: Schema.NullOr(Schema.String),
    }),
    success: Schema.Boolean,
  }),
};
