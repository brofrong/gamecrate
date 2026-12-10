// Пакет @cg/rpc: схемы RPC-групп auth/library/admin/session/streamSettings, общие для
// сервера и SPA, и протокол агента `AgentRpcs` (только оркестратор, не входит в `AppRpcs`).
import { AdminRpcs } from "./admin";
import { AuthRpcs, PublicAuthRpcs } from "./auth";
import { EpicRpcs } from "./egs";
import { LibraryRpcs } from "./library";
import { SessionRpcs } from "./session";
import { ShareGuestRpcs, ShareRpcs } from "./share";
import { SteamLoginRpcs } from "./steamLogin";
import { StreamSettingsRpcs } from "./streamSettings";
import { AccountRpcs } from "./tariffs";
import { TimeRpcs } from "./time";

export * from "./admin";
export * from "./agent";
export * from "./auth";
export * from "./cloud";
export * from "./runtime/cloudBilling";
export * from "./egs";
export * from "./library";
export * from "./runtime/logBuffer";
export * from "./loginMethods";
export * from "./logs";
export * from "./ownGames";
export * from "./session";
export * from "./settings";
export * from "./share";
export * from "./steamLogin";
export * from "./streamAccess";
export * from "./runtime/streamBody";
export * from "./streamSettings";
export * from "./tariffs";
export * from "./time";
export * from "./tunnel";
export * from "./runtime/wsBridge";

/** Все RPC-группы приложения; сервер обслуживает их на `/rpc`, SPA строит по ней клиента. */
export const AppRpcs = AuthRpcs.merge(
  PublicAuthRpcs,
  AccountRpcs,
  AdminRpcs,
  EpicRpcs,
  LibraryRpcs,
  SessionRpcs,
  ShareRpcs,
  ShareGuestRpcs,
  TimeRpcs,
  SteamLoginRpcs,
  StreamSettingsRpcs,
);
