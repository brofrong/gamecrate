import type { StreamSettings } from "@cg/rpc";
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";
import { serverOffset } from "@/shared/lib/serverClock";
import { markReceived } from "@/shared/lib/receivedAt";
import { retryStreamUnless } from "@/shared/lib/retryStream";
import { Api, sessionKeys } from "@/shared/rpc";

/**
 * Активная сессия (не `ended`/`failed`) или `null`; сервер присылает каждое изменение, в том
 * числе с другого устройства. `Unauthorized` не повторяется; любой другой сбой, включая
 * `Interrupt` при деплое (`retryStreamUnless`), — переподписка через 3 с. `keepAlive`, чтобы
 * `QueueWatcher` в `__root.tsx` не терял обновления, когда карточку сессии никто не рисует.
 */
export const activeSessionAtom = Atom.keepAlive(
  Api.runtime.atom(
    retryStreamUnless(
      () =>
        Stream.unwrap(
          Api.use((client) =>
            Effect.succeed(client("session.watchActive", undefined)),
          ),
        ).pipe(
          Stream.tap((view) =>
            Effect.sync(() => {
              if (view === null) return;
              markReceived(view);
              serverOffset(view);
            }),
          ),
        ),
      (error) => error._tag === "Unauthorized",
    ),
  ),
);

/** Уже есть активная сессия — вернёт её. */
export const startSessionAtom = Api.mutation("session.start");
export const startSessionArgs = (appId: number) =>
  ({ payload: { appId }, reactivityKeys: sessionKeys }) as const;

/**
 * Пока поток идёт — `Success` с `waiting`; после терминального состояния — без `waiting`.
 * Обрыв сокета — `Failure` с прошлым значением, переподписка — `useAtomRefresh`.
 * Не keepAlive: ушли со страницы — подписка отменяется.
 */
export const sessionWatchAtom = Atom.family((sessionId: string) =>
  Api.runtime.atom(
    Stream.unwrap(
      Api.use((client) =>
        Effect.succeed(client("session.watch", { sessionId })),
      ),
    ),
  ),
);

/** `inputAgeMs` — мс с последнего ввода. */
export const heartbeatAtom = Api.mutation("session.heartbeat");

/** Замеры стрима; ответ — последние кадры игры. */
export const reportStreamAtom = Api.mutation("session.reportStream");

export const stopSessionAtom = Api.mutation("session.stop");

/** Мутация, а не запрос: список нужен только открытому меню, кэш и общий атом ни к чему. */
export const sessionWindowsAtom = Api.mutation("session.windows");

/** Возвращает список уже после переключения. */
export const focusWindowAtom = Api.mutation("session.focusWindow");

/** Ключ реактивности настроек стрима: `save` перезапрашивает `get` следующей сессией. */
const streamSettingsKeys = ["streamSettings"] as const;

export const streamSettingsAtom = Api.query("streamSettings.get", undefined, {
  reactivityKeys: streamSettingsKeys,
});

/** Debounce — в `useStreamSettings`. */
export const saveStreamSettingsAtom = Api.mutation("streamSettings.save");
export const saveStreamSettingsArgs = (settings: StreamSettings) =>
  ({ payload: settings, reactivityKeys: streamSettingsKeys }) as const;
