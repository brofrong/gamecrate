// «Поделиться» владельца (спека «Ссылка на сессию» §7): представление из потока `share.watch`,
// действия `share.*` и тост «Вася подключился» по разнице id гостей между значениями потока.
// Раздел меню (`SharePanel`) и плашка над стримом (`InputTakenBar`) получают готовый
// `ShareController` и в RPC не ходят — их можно рисовать в тестах без атомов.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { ShareOwnerView } from "@cg/rpc";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  shareCreateAtom,
  shareKickAtom,
  shareSetGuestAtom,
  shareTakeBackAtom,
  shareWatchAtom,
} from "@/features/share/rpc";
import { errorTag } from "@/shared/rpc";

export type ShareController = {
  /** Последнее значение `share.watch`; `null` — ещё не пришло (или сессии уже нет). */
  readonly view: ShareOwnerView | null;
  /** Завести (или получить уже заведённый) код ссылки; отказ — тост и `null`. */
  readonly create: () => Promise<string | null>;
  /**
   * Права гостя целиком: геймпад (`gamepad`), клавиатура (`keyboard`, может быть
   * у нескольких гостей сразу) и мышь (`mouse`, не больше одного — заберёт её у
   * прежнего держателя).
   */
  readonly setGuest: (
    guestId: string,
    gamepad: boolean,
    keyboard: boolean,
    mouse: boolean,
  ) => void;
  readonly kick: (guestId: string) => void;
  /** «Вернуть себе» мышь (клавиатуру гостей не трогает — она может быть общей). */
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
  const setGuest = useAtomSet(shareSetGuestAtom, { mode: "promiseExit" });
  const kick = useAtomSet(shareKickAtom, { mode: "promiseExit" });
  const takeBack = useAtomSet(shareTakeBackAtom, { mode: "promiseExit" });
  const onCreate = useCallback(
    () =>
      create({ payload: { sessionId } }).then((exit) => {
        reportFailure(exit);
        return Exit.isSuccess(exit) ? exit.value.code : null;
      }),
    [create, sessionId],
  );

  const onSetGuest = useCallback(
    (guestId: string, gamepad: boolean, keyboard: boolean, mouse: boolean) => {
      void setGuest({ payload: { guestId, gamepad, keyboard, mouse } }).then(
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
      create: onCreate,
      setGuest: onSetGuest,
      kick: onKick,
      takeBack: onTakeBack,
    }),
    [view, onCreate, onSetGuest, onKick, onTakeBack],
  );
}
