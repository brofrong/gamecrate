// Свой сокет: сервер узнаёт гостя по cookie `cg_guest` из WebSocket-апгрейда, а её ставит только
// `POST /api/share/<код>/join`. Поэтому атомы читает лишь `GuestStream`, смонтированный после
// входа; основной сокет (`Api` в `src/shared/rpc/client.ts`) открыт раньше и без cookie.
import { ShareGuestRpcs } from "@cg/rpc";
import { BrowserSocket } from "@effect/platform-browser";
import { Effect, Layer, Stream } from "effect";
import { AtomRpc } from "effect/reactivity";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { retryStreamUnless } from "@/shared/lib/retryStream";

/** `ws(s)://<тот же хост>/rpc`: cookie гостя уходит с апгрейдом сама (same origin). */
const rpcUrl = () => {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/rpc`;
};

export class GuestApi extends AtomRpc.Service<GuestApi>()("@cg/web/GuestApi", {
  group: ShareGuestRpcs,
  protocol: (_get) =>
    RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
      Layer.provide(BrowserSocket.layerWebSocket(rpcUrl())),
      Layer.provide(RpcSerialization.layerNdjson),
    ),
}) {}

/**
 * Значение при каждом изменении и раз в 5 с. Обрыв сокета и деплой — переподписка через 3 с;
 * `Unauthorized` (cookie нет или она чужая) — без повтора. Не keepAlive.
 */
export const guestWatchAtom = GuestApi.runtime.atom(
  retryStreamUnless(
    () =>
      Stream.unwrap(
        GuestApi.use((client) =>
          Effect.succeed(client("share.watchGuest", undefined)),
        ),
      ),
    (error) => error._tag === "Unauthorized",
  ),
);

/** `inputAgeMs` — мс с последнего ввода. */

export const guestHeartbeatAtom = GuestApi.mutation("share.guestHeartbeat");
