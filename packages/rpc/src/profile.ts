import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";

/** Длина имени игрока. */
export const MAX_NAME_LENGTH = 40;

/**
 * Вход на сайт с одного устройства. Токен сессии сюда не попадает: им можно войти.
 * `lastSeenAt` точен до суток — Better Auth обновляет сессию раз в день.
 */
export const LoginDevice = Schema.Struct({
  id: Schema.String,
  userAgent: Schema.NullOr(Schema.String),
  ipAddress: Schema.NullOr(Schema.String),
  lastSeenAt: Schema.String,
  current: Schema.Boolean,
});
export type LoginDevice = typeof LoginDevice.Type;

export const ProfileView = Schema.Struct({
  memberSince: Schema.String,
  /** Текущее устройство первым, дальше — по последней активности. */
  devices: Schema.Array(LoginDevice),
});
export type ProfileView = typeof ProfileView.Type;

/** `code` — код ушёл на почту; `word` — настоящей почты нет, вводят `deletionWord`. */
export const DeletionConfirm = Schema.Literals(["code", "word"]);
export type DeletionConfirm = typeof DeletionConfirm.Type;

export const deletionWord = "удалить";

/** Идёт игра или установка, начатая игроком: сервер ещё пишет его данные. */
export class DeletionBlocked extends Schema.TaggedError<DeletionBlocked>()(
  "DeletionBlocked",
  { reason: Schema.Literals(["session", "install"]) },
) {}

/** `expired` — код устарел, не запрашивался или кончились попытки. */
export class DeletionNotConfirmed extends Schema.TaggedError<DeletionNotConfirmed>()(
  "DeletionNotConfirmed",
  { reason: Schema.Literals(["wrong", "expired"]) },
) {}

export class DeletionMailFailed extends Schema.TaggedError<DeletionMailFailed>()(
  "DeletionMailFailed",
  {},
) {}

export const ProfileRpcs = RpcGroup.make(
  Rpc.make("profile.get", { success: ProfileView }),
  Rpc.make("profile.signOutDevice", {
    payload: { id: Schema.String },
  }),
  Rpc.make("profile.signOutOthers"),
  Rpc.make("profile.requestDeletion", {
    success: DeletionConfirm,
    error: Schema.Union([DeletionBlocked, DeletionMailFailed]),
  }),
  Rpc.make("profile.delete", {
    payload: { confirmation: Schema.String },
    error: Schema.Union([DeletionBlocked, DeletionNotConfirmed]),
  }),
).middleware(AuthMiddleware);
