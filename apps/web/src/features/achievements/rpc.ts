import type { SiteEvent } from "@cg/rpc";
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";
import { retryStreamUnless } from "@/shared/lib/retryStream";
import { Api, sessionKeys } from "@/shared/rpc";

const achievementKeys = ["achievements"] as const;

const clock = () => ({
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

/** Ключ `session`: после игры меняется прогресс. */
export const achievementsAtom = Api.query("achievements.list", clock(), {
  reactivityKeys: [...achievementKeys, ...sessionKeys],
});

/**
 * Сколько ачивок ждут открытия. Один поток на точку в меню и плашку в игре; `keepAlive`: при
 * переходе из раздела в игру прошлое число нужно, чтобы понять, что пришла новая.
 */
export const unopenedAtom = Atom.keepAlive(
  Api.runtime.atom(
    retryStreamUnless(
      () =>
        Stream.unwrap(
          Api.use((client) =>
            Effect.succeed(client("achievements.watchUnopened", clock())),
          ),
        ),
      (error) => error._tag === "Unauthorized",
    ),
  ),
);

export const openAchievementAtom = Api.mutation("achievements.open");
export const openAchievementArgs = (id: string) =>
  ({ payload: { id }, reactivityKeys: achievementKeys }) as const;

/**
 * Пасхалка или действие на сайте; ответ — сколько ачивок добавилось. `keepAlive`: страница, где
 * сработало, часто закрывается раньше ответа, и запрос бы прервался.
 */
export const siteEventAtom = Atom.keepAlive(Api.mutation("achievements.done"));
export const siteEventArgs = (what: SiteEvent) =>
  ({ payload: { what }, reactivityKeys: achievementKeys }) as const;

/** Нажал цену игры, которой у него нет. */
export const wantedAtom = Atom.keepAlive(Api.mutation("achievements.wanted"));

/** С чего играют; что из этого засчитать, решает сервер. */
export const playReportAtom = Api.mutation("achievements.playing");
