// Атомы RPC игровой сессии: активная сессия, запуск, поток состояния, heartbeat,
// остановка и настройки стрима.
import type { StreamSettings } from "@cg/rpc";
import { Effect, Stream } from "effect";
import { Atom } from "effect/reactivity";
import { retryStreamUnless } from "@/shared/lib/retryStream";
import { Api, sessionKeys } from "@/shared/rpc";

/**
 * Активная сессия пользователя (не `ended`/`failed`) или `null` — живой поток
 * `session.watchActive`: сервер сам присылает новое значение при каждом изменении
 * (сессия началась на другом устройстве/вкладке, сменила состояние, закончилась) —
 * без ручных перезапросов атома. `Unauthorized` (гость или истёкшая сессия) не
 * повторяется — сразу `Failure`; любая другая причина сбоя, включая обрыв сокета,
 * временный сбой сервера, и `Interrupt`/defect (сервер шлёт `Exit` при штатном
 * деплое/перезапуске — `retryStreamUnless`, `shared/lib/retryStream.ts`) — переподписка
 * через 3 с. `keepAlive`: подписка держится, даже когда карточку сессии никто не
 * рисует (её компонент размонтирован), чтобы `QueueWatcher` в `__root.tsx` не терял
 * обновления сессии, запущенной на другом устройстве.
 */
export const activeSessionAtom = Atom.keepAlive(
  Api.runtime.atom(
    retryStreamUnless(
      () =>
        Stream.unwrap(
          Api.use((client) =>
            Effect.succeed(client("session.watchActive", undefined)),
          ),
        ),
      (error) => error._tag === "Unauthorized",
    ),
  ),
);

/** Запустить игру (или получить уже активную сессию). */
export const startSessionAtom = Api.mutation("session.start");
export const startSessionArgs = (appId: number) =>
  ({ payload: { appId }, reactivityKeys: sessionKeys }) as const;

/**
 * Поток `session.watch`: последнее представление сессии. Пока поток идёт — `Success`
 * с `waiting`; после терминального состояния поток завершается — `Success` без `waiting`.
 * Обрыв сокета — `Failure` (с прошлым значением): переподписка — `useAtomRefresh`.
 * Атом не keepAlive: ушли со страницы — подписка отменяется.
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

/** Heartbeat страницы сессии (`inputAgeMs` — мс с последнего ввода). */
export const heartbeatAtom = Api.mutation("session.heartbeat");

/** Попросить остановить сессию («Выйти из игры»). */
export const stopSessionAtom = Api.mutation("session.stop");

/** Ключ реактивности настроек стрима: `save` перезапрашивает `get` следующей сессией. */
const streamSettingsKeys = ["streamSettings"] as const;

/** Настройки стрима из аккаунта (качество, битрейт, разрешение, отладка, спека §4). */
export const streamSettingsAtom = Api.query("streamSettings.get", undefined, {
  reactivityKeys: streamSettingsKeys,
});

/** Сохранить настройки стрима (меню сессии, с debounce — `useStreamSettings`). */
export const saveStreamSettingsAtom = Api.mutation("streamSettings.save");
export const saveStreamSettingsArgs = (settings: StreamSettings) =>
  ({ payload: settings, reactivityKeys: streamSettingsKeys }) as const;
