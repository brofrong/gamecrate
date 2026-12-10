// Только для владельца сессии; страница гостя ходит через свой сокет (`guest/GuestApi.ts`).
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";
import { retryStreamUnless } from "@/shared/lib/retryStream";
import { Api } from "@/shared/rpc";

/**
 * Сервер шлёт значение при каждом изменении и раз в 5 с. Обрыв сокета и деплой — переподписка
 * через 3 с; `SessionNotFound` и `Unauthorized` — без повтора. Не keepAlive.
 */
export const shareWatchAtom = Atom.family((sessionId: string) =>
  Api.runtime.atom(
    retryStreamUnless(
      () =>
        Stream.unwrap(
          Api.use((client) =>
            Effect.succeed(client("share.watch", { sessionId })),
          ),
        ),
      (error) =>
        error._tag === "SessionNotFound" || error._tag === "Unauthorized",
    ),
  ),
);

export const shareCreateAtom = Api.mutation("share.create");

/** Клавиатура — у нескольких гостей сразу; мышь — у одного, забирает её у прежнего. */
export const shareSetGuestAtom = Api.mutation("share.setGuest");

export const shareKickAtom = Api.mutation("share.kick");

/** «Вернуть себе» — только мышь у всех гостей; клавиатуру гостей не трогает. */
export const shareTakeBackAtom = Api.mutation("share.takeBackInput");
