// Полный `Tariff` (с `priceRub`, которого нет в `loadBalance`) берёт `loadEffectiveTariff` — тот
// же, что у `admin.users.plan`, чтобы маппинг `FALLBACK_TARIFF` не дублировался.
import { Db, hourPacks, loadBalance, tariffs } from "@cg/db";
import {
  AccountRpcs,
  CurrentUser,
  type PlayerPlan,
  toPublicTariff,
} from "@cg/rpc";
import { asc, isNull } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { loadEffectiveTariff, toHourPack, toTariff } from "../admin/tariffs";

const publicTariffs = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select()
      .from(tariffs)
      .where(isNull(tariffs.archivedAt))
      .orderBy(asc(tariffs.queuePriority), asc(tariffs.name));
    return rows.map((row) => toPublicTariff(toTariff(row)));
  }).pipe(Effect.orDie);

/** Пакеты часов — докупка сверх тарифа. */
const publicHourPacks = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select()
      .from(hourPacks)
      .where(isNull(hourPacks.archivedAt))
      .orderBy(asc(hourPacks.name));
    return rows.map(toHourPack);
  }).pipe(Effect.orDie);

export const AccountRpcHandlers = AccountRpcs.toLayer({
  "account.plan": () =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      const now = yield* DateTime.nowAsDate;
      const balance = yield* loadBalance(current.id, now);
      const tariff = yield* loadEffectiveTariff(balance.tariff.id);
      // `remainingMs === null` — безлимит: ни остатка, ни пополнения.
      const remainingMinutes =
        balance.remainingMs === null
          ? null
          : Math.max(0, Math.floor(balance.remainingMs / 60_000));
      const nextRefillAt =
        balance.remainingMs === null
          ? null
          : balance.periodEndsAt.toISOString();
      return {
        tariff: toPublicTariff(tariff),
        remainingMinutes,
        grantEndsAt: balance.grantEndsAt?.toISOString() ?? null,
        nextRefillAt,
        tariffs: yield* publicTariffs(),
        hourPacks: yield* publicHourPacks(),
      } satisfies PlayerPlan;
    }),
});
