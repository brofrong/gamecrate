import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { SessionStage, SessionState } from "../session";
import { SessionHealth } from "../streamHealth";
import { NonNegativeInt } from "./common";

/**
 * Почту пользователя не отдаём. `workerId`/`slot: null` — сессия не размещена.
 * `queuePosition: null` — не в очереди или оценка ещё не считалась. `steamDialog` —
 * заголовок модального окна Steam, `null` — окна нет; в отличие от
 * `SessionView.steamDialog`, не зависит от `state`.
 */
export const AdminSession = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  userName: Schema.String,
  appId: Schema.Int,
  gameName: Schema.String,
  workerId: Schema.NullOr(Schema.String),
  slot: Schema.NullOr(NonNegativeInt),
  state: SessionState,
  stage: Schema.NullOr(SessionStage),
  createdAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
  lastInputAt: Schema.NullOr(Schema.String),
  failReason: Schema.NullOr(Schema.String),
  queuePosition: Schema.NullOr(Schema.Int),
  steamDialog: Schema.NullOr(Schema.String),
});
export type AdminSession = typeof AdminSession.Type;

export const sessionsRpcs = {
  // Активные и недавние (завершённые за 7 дней, новые сверху, не больше 50);
  // `failedOnly` — только `failed`.
  list: Rpc.make("admin.sessions.list", {
    payload: Schema.Struct({ failedOnly: Schema.Boolean }),
    success: Schema.Struct({
      active: Schema.Array(AdminSession),
      recent: Schema.Array(AdminSession),
    }),
  }),
  // Неизвестная сессия — пустые ряды.
  health: Rpc.make("admin.sessions.health", {
    payload: Schema.Struct({ sessionId: Schema.String }),
    success: SessionHealth,
  }),
  // Без проверки владельца. Существующая сессия (даже завершённая) — `true`,
  // неизвестный id — `false`.
  stop: Rpc.make("admin.sessions.stop", {
    payload: Schema.Struct({ sessionId: Schema.String }),
    success: Schema.Boolean,
  }),
};
