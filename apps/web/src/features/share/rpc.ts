// Атомы RPC «Поделиться» у владельца сессии; страница гостя ходит через свой сокет
// (`guest/GuestApi.ts`).
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";
import { retryStreamUnless } from "@/shared/lib/retryStream";
import { Api } from "@/shared/rpc";

/**
 * «Поделиться» владельца (спека «Ссылка на сессию» §7): поток `share.watch` — ссылка, гости
 * и `pending`; сервер шлёт новое значение при каждом изменении и раз в 5 с. Обрыв сокета и
 * перезапуск сервера — переподписка через 3 с (`retryStreamUnless`, как `activeSessionAtom`);
 * `SessionNotFound` (сессия кончилась) и `Unauthorized` — без повтора. Не keepAlive: ушли со
 * страницы сессии — подписка отменяется.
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

/** Завести ссылку (первое «Скопировать ссылку»). */
export const shareCreateAtom = Api.mutation("share.create");

/**
 * Права гостя: геймпад, клавиатура (может быть у нескольких гостей сразу)
 * и/или мышь (не больше одного гостя — забирает её у прежнего держателя).
 */
export const shareSetGuestAtom = Api.mutation("share.setGuest");

/** Выгнать гостя (✕ в строке). */
export const shareKickAtom = Api.mutation("share.kick");

/** «Вернуть себе» — только мышь у всех гостей; клавиатуру гостей не трогает. */
export const shareTakeBackAtom = Api.mutation("share.takeBackInput");
