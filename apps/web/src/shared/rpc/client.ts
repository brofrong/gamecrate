// Effect RPC-клиент по WebSocket на `/rpc` (NDJSON, как на сервере); атомы — в
// `features/<фича>/rpc.ts`.
import { AppRpcs } from "@cg/rpc";
import { BrowserSocket } from "@effect/platform-browser";
import { Layer } from "effect";
import { AtomRpc } from "effect/reactivity";
import { RpcClient, RpcSerialization } from "effect/rpc";

/** `ws(s)://<тот же хост>/rpc`: cookie сессии уходит с апгрейдом сам (same origin). */
const rpcUrl = () => {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/rpc`;
};

export class Api extends AtomRpc.Service<Api>()("@cg/web/Api", {
  group: AppRpcs,
  protocol: (_get) =>
    RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
      Layer.provide(BrowserSocket.layerWebSocket(rpcUrl())),
      Layer.provide(RpcSerialization.layerNdjson),
    ),
}) {}
