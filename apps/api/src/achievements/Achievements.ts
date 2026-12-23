// Выдача и показ ачивок. Ничего не спрашивает у Steam: всё, что нужно, проход уже положил в базу.
import type { Db } from "@cg/db";
import {
  type AchievementId,
  type AchievementList,
  AchievementNotFound,
  type AchievementView,
  achievementIds,
  type OpenedAchievement,
} from "@cg/rpc";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  PubSub,
  type Scope,
  Stream,
} from "effect";
import * as AchievementRepo from "./AchievementRepo";
import { catalog } from "./catalog";
import type { Facts } from "./Facts";
import * as FactsRepo from "./FactsRepo";

/** Сигнал лишь ускоряет показ: пропавший заменит перечитывание. */
const REREAD = "30 seconds";
/** Привязка Steam или годовщина случаются и без игры, а проход смотрит только игравших. */
const RECHECK = "5 minutes";
const signalBuffer = 256;

const ids: ReadonlyArray<AchievementId> = achievementIds;

const known = (id: string): AchievementId | undefined =>
  ids.find((achievementId) => achievementId === id);

const isAvailable = (id: AchievementId, facts: Facts) =>
  catalog[id].available?.(facts) ?? true;

type Earned = Effect.Success<ReturnType<typeof AchievementRepo.earned>>;
type Shares = Effect.Success<ReturnType<typeof AchievementRepo.shares>>;

const shareOf = (shares: Shares, id: AchievementId) =>
  shares === null ? null : (shares.get(id) ?? 0);

const openedView = (
  id: AchievementId,
  earnedAt: Date,
  shares: Shares,
): OpenedAchievement => {
  const { section, rarity, name, how, secret } = catalog[id];
  return {
    _tag: "Opened",
    id,
    section,
    rarity,
    name,
    how,
    secret: secret === true,
    earnedAt: earnedAt.toISOString(),
    share: shareOf(shares, id),
  };
};

const viewOf = (
  id: AchievementId,
  facts: Facts,
  earned: Earned,
  shares: Shares,
): ReadonlyArray<AchievementView> => {
  const { section, rarity, name, how, secret, check } = catalog[id];
  const own = earned.get(id);
  if (own !== undefined)
    return own.openedAt === null
      ? [{ _tag: "Sealed", id, section, rarity }]
      : [openedView(id, own.earnedAt, shares)];
  if (!isAvailable(id, facts)) return [];
  if (secret === true) return [{ _tag: "Hidden", section, rarity }];
  return [
    {
      _tag: "Locked",
      id,
      section,
      rarity,
      name,
      how,
      progress: check(facts).progress ?? null,
      share: shareOf(shares, id),
    },
  ];
};

export class Achievements extends Context.Service<
  Achievements,
  {
    /** Момент, с которого все начали с нуля. */
    readonly start: Date;
    /** Выдаёт заслуженное; ответ — только новые. */
    readonly check: (
      userId: string,
      now: Date,
    ) => Effect.Effect<ReadonlyArray<string>>;
    readonly list: (
      userId: string,
      timeZone: string,
      now: Date,
    ) => Effect.Effect<AchievementList>;
    readonly open: (
      userId: string,
      id: string,
      now: Date,
    ) => Effect.Effect<OpenedAchievement, AchievementNotFound>;
    /** Сколько ачивок ждут открытия: число сразу и после каждого изменения. */
    readonly watchUnopened: (
      userId: string,
      timeZone: string,
    ) => Stream.Stream<number>;
  }
>()("@cg/api/Achievements") {
  static readonly make: Effect.Effect<
    Achievements["Service"],
    never,
    Db | Scope.Scope
  > = Effect.gen(function* () {
    const context = yield* Effect.context<Db>();
    const start = yield* AchievementRepo.startedAt(yield* DateTime.nowAsDate);
    const changed = yield* Effect.acquireRelease(
      PubSub.sliding<string>(signalBuffer),
      PubSub.shutdown,
    );

    const award = (userId: string, facts: Facts, now: Date) =>
      Effect.gen(function* () {
        const earned = yield* AchievementRepo.earned(userId);
        const fresh = yield* AchievementRepo.award(
          userId,
          ids.filter(
            (id) =>
              // Видимость не спрашиваем: ачивку могли заслужить за минуту до того, как она скрылась.
              !earned.has(id) && catalog[id].check(facts).earned,
          ),
          now,
        );
        if (fresh.length > 0) yield* PubSub.publish(changed, userId);
        return fresh;
      });

    const check = (userId: string, now: Date) =>
      FactsRepo.load(userId, start, now).pipe(
        Effect.flatMap((facts) => award(userId, facts, now)),
        Effect.provide(context),
        Effect.withSpan("Achievements.check"),
      );

    const list = (userId: string, timeZone: string, now: Date) =>
      Effect.gen(function* () {
        yield* AchievementRepo.rememberTimeZone(userId, timeZone);
        const facts = yield* FactsRepo.load(userId, start, now);
        // Иначе до минуты висело бы «10 из 10» без награды.
        yield* award(userId, facts, now);
        const [earned, shares] = yield* Effect.all([
          AchievementRepo.earned(userId),
          AchievementRepo.shares(start),
        ]);
        return {
          items: ids.flatMap((id) => viewOf(id, facts, earned, shares)),
        };
      }).pipe(Effect.provide(context), Effect.withSpan("Achievements.list"));

    const open = (userId: string, id: string, now: Date) =>
      Effect.gen(function* () {
        const achievementId = known(id);
        const earnedAt =
          achievementId === undefined
            ? undefined
            : yield* AchievementRepo.open(userId, achievementId, now);
        if (achievementId === undefined || earnedAt === undefined)
          return yield* new AchievementNotFound();
        yield* PubSub.publish(changed, userId);
        // Ачивки за открытые ачивки приходят сразу.
        yield* check(userId, now);
        return openedView(
          achievementId,
          earnedAt,
          yield* AchievementRepo.shares(start),
        );
      }).pipe(Effect.provide(context), Effect.withSpan("Achievements.open"));

    const watchUnopened = (userId: string, timeZone: string) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changed);
          const recheck = DateTime.nowAsDate.pipe(
            Effect.flatMap((now) => check(userId, now)),
          );
          yield* AchievementRepo.rememberTimeZone(userId, timeZone);
          yield* recheck;
          const signals = Stream.merge(
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((id) => id === userId),
            ),
            Stream.tick(REREAD).pipe(Stream.drop(1)),
          );
          const triggers = Stream.merge(
            signals,
            Stream.tick(RECHECK).pipe(
              Stream.drop(1),
              Stream.mapEffect(() => recheck),
            ),
          );
          const read = AchievementRepo.unopened(userId);
          return Stream.concat(
            Stream.fromEffect(read),
            Stream.mapEffect(triggers, () => read),
          ).pipe(Stream.changes);
        }),
      ).pipe(Stream.provideContext(context));

    return Achievements.of({ start, check, list, open, watchUnopened });
  });

  static readonly layer: Layer.Layer<Achievements, never, Db> = Layer.effect(
    Achievements,
    Achievements.make,
  );
}
