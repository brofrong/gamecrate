import { Api } from "@/shared/rpc";

/** `Unauthorized` — не вошёл. */
export const meAtom = Api.query("auth.me", undefined);

/** Доступно без сессии. */
export const providersAtom = Api.query("auth.providers", undefined);
