// Контракт RPC, общий для сервера и SPA. `AgentRpcs` — протокол агента, только для
// оркестратора, в `AppRpcs` не входит.
import { AchievementsRpcs } from "./achievements";
import { AdminRpcs } from "./admin";
import { AuthRpcs, PublicAuthRpcs } from "./auth";
import { EpicRpcs } from "./egs";
import { FeedbackRpcs } from "./feedback";
import { LibraryRpcs } from "./library";
import { ProfileRpcs } from "./profile";
import { SessionRpcs } from "./session";
import { ShareGuestRpcs, ShareRpcs } from "./share";
import { SteamLoginRpcs } from "./steamLogin";
import { StreamSettingsRpcs } from "./streamSettings";
import { AccountRpcs } from "./tariffs";
import { TimeRpcs } from "./time";

export * from "./achievements";
export * from "./admin";
export * from "./agent";
export * from "./auth";
export * from "./cloud";
export * from "./runtime/cloudBilling";
export * from "./egs";
export * from "./feedback";
export * from "./library";
export * from "./runtime/logBuffer";
export * from "./loginMethods";
export * from "./logs";
export * from "./ownGames";
export * from "./profile";
export * from "./session";
export * from "./settings";
export * from "./share";
export * from "./steamLogin";
export * from "./streamAccess";
export * from "./streamHealth";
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
  AchievementsRpcs,
  AdminRpcs,
  EpicRpcs,
  LibraryRpcs,
  ProfileRpcs,
  SessionRpcs,
  ShareRpcs,
  ShareGuestRpcs,
  TimeRpcs,
  SteamLoginRpcs,
  StreamSettingsRpcs,
  FeedbackRpcs,
);
