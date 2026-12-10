import { Schema, Struct } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";
import {
  maxBitrateMbps,
  minBitrateMbps,
  StreamResolution,
} from "./streamSettings";

const Name60 = Schema.Trim.check(Schema.isBetweenLength(1, 60));

/** Обе границы включительно. */
const IntBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

/**
 * `null`: `priceRub` — бесплатный или не продаётся отдельно, `monthlyMinutes` — безлимит,
 * `maxSessionMinutes` — без ограничения. `isDefault` — ровно у одного (индекс
 * `tariffs_default_idx`). Архивный не выдаётся новым, но у выданных ранее действует.
 */
export const Tariff = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  priceRub: Schema.NullOr(Schema.Int),
  queuePriority: Schema.Int,
  monthlyMinutes: Schema.NullOr(Schema.Int),
  rollover: Schema.Boolean,
  maxResolution: StreamResolution,
  maxBitrateMbps: Schema.Int,
  maxSessionMinutes: Schema.NullOr(Schema.Int),
  isDefault: Schema.Boolean,
  archived: Schema.Boolean,
});
export type Tariff = typeof Tariff.Type;

/** `isDefault`/`archived` меняются отдельными методами `admin.tariffs.setDefault`/`setArchived`. */
export const TariffInput = Schema.Struct({
  name: Name60,
  priceRub: Schema.NullOr(IntBetween(0, 1_000_000)),
  queuePriority: IntBetween(0, 1000),
  monthlyMinutes: Schema.NullOr(IntBetween(60, 100_000)),
  rollover: Schema.Boolean,
  maxResolution: StreamResolution,
  maxBitrateMbps: IntBetween(minBitrateMbps, maxBitrateMbps),
  maxSessionMinutes: Schema.NullOr(IntBetween(10, 10_000)),
});
export type TariffInput = typeof TariffInput.Type;

/**
 * Разовая докупка минут сверх тарифа. `priceRub: null` — временно не продаётся; архив
 * снимает с продажи, не трогая купленные начисления (`minute_credits`).
 */
export const HourPack = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  minutes: Schema.Int,
  priceRub: Schema.NullOr(Schema.Int),
  archived: Schema.Boolean,
});
export type HourPack = typeof HourPack.Type;

export const HourPackInput = Schema.Struct({
  name: Name60,
  minutes: IntBetween(60, 100_000),
  priceRub: Schema.NullOr(IntBetween(0, 1_000_000)),
});
export type HourPackInput = typeof HourPackInput.Type;

const publicTariffKeys = [
  "id",
  "name",
  "priceRub",
  "queuePriority",
  "monthlyMinutes",
  "rollover",
  "maxResolution",
  "maxBitrateMbps",
  "maxSessionMinutes",
] as const;

export const PublicTariff = Tariff.mapFields(Struct.pick(publicTariffKeys));
export type PublicTariff = typeof PublicTariff.Type;

export const toPublicTariff = (tariff: Tariff): PublicTariff =>
  Struct.pick(tariff, publicTariffKeys);

/**
 * `remainingMinutes` — `null` при безлимите, иначе ≥ 0 (долг между тиками `computeBalance`
 * игроку не показывается). `grantEndsAt: null` — бессрочно или тариф по умолчанию.
 * `nextRefillAt: null` — безлимит. Каталог без архивных, тарифы по возрастанию приоритета.
 */
export const PlayerPlan = Schema.Struct({
  tariff: PublicTariff,
  remainingMinutes: Schema.NullOr(Schema.Int),
  grantEndsAt: Schema.NullOr(Schema.String),
  nextRefillAt: Schema.NullOr(Schema.String),
  tariffs: Schema.Array(PublicTariff),
  hourPacks: Schema.Array(HourPack),
});
export type PlayerPlan = typeof PlayerPlan.Type;

export const AccountRpcs = RpcGroup.make(
  Rpc.make("account.plan", { success: PlayerPlan }),
).middleware(AuthMiddleware);
