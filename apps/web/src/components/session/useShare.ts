// «Поделиться» владельца (спека «Ссылка на сессию» §7): представление из потока `share.watch`,
// действия `share.*` и тост «Вася подключился» по разнице id гостей между значениями потока.
// Раздел меню (`SharePanel`) и плашка над стримом (`InputTakenBar`) получают готовый
// `ShareController` и в RPC не ходят — их можно рисовать в тестах без атомов.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { ShareOwnerView } from "@cg/rpc";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  errorTag,
  shareCreateAtom,
  shareKickAtom,
  shareRevokeAtom,
  shareSetGuestAtom,
  shareTakeBackAtom,
  shareWatchAtom,
} from "@/rpc";

export type ShareController = {
  /** Последнее значение `share.watch`; `null` — ещё не пришло (или сессии уже нет). */
  readonly view: ShareOwnerView | null;
  /** Ссылку отозвали на этой странице — кнопка «Новая ссылка» вместо «Создать ссылку». */
  readonly revoked: boolean;
  readonly create: () => void;
  readonly revoke: () => void;
  /** Права гостя целиком: геймпад (`gamepad`) и клавиатура с мышью (`mkControl`). */
  readonly setGuest: (
    guestId: string,
    gamepad: boolean,
    mkControl: boolean,
  ) => void;
  readonly kick: (guestId: string) => void;
  /** «Вернуть себе» клавиатуру и мышь. */
  readonly takeBack: () => void;
};

/** Отказ мутации `share.*` — тостом; `NoFreeGamepad` — тем же текстом, что подсказка у иконки. */
const reportFailure = (exit: Exit.Exit<unknown, { readonly _tag: string }>) => {
  if (Exit.isSuccess(exit)) return;
  toast.error(
    errorTag(exit.cause) === "NoFreeGamepad"
      ? "Все геймпады заняты"
      : "Не получилось. Попробуйте ещё раз.",
  );
};

/**
 * Тост «<имя> подключился» на каждого гостя, которого не было в прошлом значении потока.
 * Первое значение — без тоста (это уже бывшие гости, а не вход на глазах владельца).
 */
function useJoinToasts(view: ShareOwnerView | null) {
  const seen = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (view === null) return;
    const prev = seen.current;
    seen.current = new Set(view.guests.map((guest) => guest.id));
    if (prev === null) return;
    for (const guest of view.guests) {
      if (!prev.has(guest.id)) toast.success(`${guest.name} подключился`);
    }
  }, [view]);
}

export function useShare(sessionId: string): ShareController {
  const watch = useAtomValue(shareWatchAtom(sessionId));
  const view = Option.getOrNull(AsyncResult.value(watch));
  useJoinToasts(view);

  const create = useAtomSet(shareCreateAtom, { mode: "promiseExit" });
  const revoke = useAtomSet(shareRevokeAtom, { mode: "promiseExit" });
  const setGuest = useAtomSet(shareSetGuestAtom, { mode: "promiseExit" });
  const kick = useAtomSet(shareKickAtom, { mode: "promiseExit" });
  const takeBack = useAtomSet(shareTakeBackAtom, { mode: "promiseExit" });
  const [revoked, setRevoked] = useState(false);

  const onCreate = useCallback(() => {
    void create({ payload: { sessionId } }).then((exit) => {
      if (Exit.isSuccess(exit)) setRevoked(false);
      reportFailure(exit);
    });
  }, [create, sessionId]);

  // Сразу: поток может прислать `code: null` раньше ответа мутации — без мигания «Создать ссылку».
  const onRevoke = useCallback(() => {
    setRevoked(true);
    void revoke({ payload: { sessionId } }).then((exit) => {
      if (Exit.isFailure(exit)) setRevoked(false);
      reportFailure(exit);
    });
  }, [revoke, sessionId]);

  const onSetGuest = useCallback(
    (guestId: string, gamepad: boolean, mkControl: boolean) => {
      void setGuest({ payload: { guestId, gamepad, mkControl } }).then(
        reportFailure,
      );
    },
    [setGuest],
  );

  const onKick = useCallback(
    (guestId: string) => {
      void kick({ payload: { guestId } }).then(reportFailure);
    },
    [kick],
  );

  const onTakeBack = useCallback(() => {
    void takeBack({ payload: { sessionId } }).then(reportFailure);
  }, [takeBack, sessionId]);

  return useMemo(
    () => ({
      view,
      revoked,
      create: onCreate,
      revoke: onRevoke,
      setGuest: onSetGuest,
      kick: onKick,
      takeBack: onTakeBack,
    }),
    [view, revoked, onCreate, onRevoke, onSetGuest, onKick, onTakeBack],
  );
}
