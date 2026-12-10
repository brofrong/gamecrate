// Атомы RPC входа: пользователь сессии и включённые на сервере способы входа.
import { Api } from "@/shared/rpc";

/** Пользователь сессии; `Unauthorized` — не вошёл. */
export const meAtom = Api.query("auth.me", undefined);

/** Какие способы входа включены на сервере — доступно без сессии. */
export const providersAtom = Api.query("auth.providers", undefined);
