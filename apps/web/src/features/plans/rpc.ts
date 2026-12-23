import { Api, sessionKeys } from "@/shared/rpc";

/** Ключ реактивности `session`: после запуска и остановки сессии остаток минут меняется. */
export const accountPlanAtom = Api.query("account.plan", undefined, {
  reactivityKeys: sessionKeys,
});
