// Канал тоннеля стрима: WebSocket `/agent/tunnel/<id>`, который агент открывает к
// оркестратору по `OpenTunnel`, несёт одно соединение api с Selkies (HTTP-запрос или WebSocket).
//
// Первое сообщение — текстовый JSON от оркестратора:
// - `TunnelOpenHttp`. Если `hasBody`, следом одно бинарное сообщение с телом (до
//   `MAX_STREAM_BODY_BYTES`). Агент отвечает `TunnelHttpResponse`, затем бинарными кусками
//   тела и закрывает канал кодом 1000; сбой — `TunnelFailure` и код 1011.
// - `TunnelOpenWs`. Агент отвечает `TunnelWsOpen` (пустой протокол — без протокола) или
//   `TunnelFailure`. Дальше кадры идут 1:1 с сохранением типа, код и причина закрытия
//   пробрасываются в обе стороны.
//
// `path` — путь у Selkies с query. Адрес назначения агент берёт только из `sessionId`
// команды (`cg-session-<id>:8080`), в канале его нет — защита от SSRF.
import { Option, Schema } from "effect";

/**
 * Общий секрет api и relay (`RELAY_SECRET`): relay слушает и в сети `proxy`, а владельца
 * сессии не проверяет, поэтому без верного заголовка отвечает 403 до БД и агента.
 * Дальше relay заголовок не передаёт.
 */
export const RELAY_SECRET_HEADER = "x-cg-relay-secret";

/** Заголовки как пары: повторяющиеся (`set-cookie`) не склеиваются. */
const HeaderPairs = Schema.Array(Schema.Tuple([Schema.String, Schema.String]));

export const TunnelOpenHttp = Schema.Struct({
  kind: Schema.Literal("http"),
  method: Schema.String,
  path: Schema.String,
  headers: HeaderPairs,
  hasBody: Schema.Boolean,
});
export type TunnelOpenHttp = typeof TunnelOpenHttp.Type;

export const TunnelOpenWs = Schema.Struct({
  kind: Schema.Literal("ws"),
  path: Schema.String,
  headers: HeaderPairs,
  /** Подпротоколы из `Sec-WebSocket-Protocol` api (пусто — не просили). */
  protocols: Schema.Array(Schema.String),
});
export type TunnelOpenWs = typeof TunnelOpenWs.Type;

export const TunnelHttpResponse = Schema.Struct({
  kind: Schema.Literal("response"),
  status: Schema.Int,
  headers: HeaderPairs,
});
export type TunnelHttpResponse = typeof TunnelHttpResponse.Type;

export const TunnelWsOpen = Schema.Struct({
  kind: Schema.Literal("open"),
  protocol: Schema.String,
});
export type TunnelWsOpen = typeof TunnelWsOpen.Type;

/** Агент не смог: Selkies не ответил, не открыл WebSocket и т. п. */
export const TunnelFailure = Schema.Struct({
  kind: Schema.Literal("error"),
  message: Schema.String,
});
export type TunnelFailure = typeof TunnelFailure.Type;

/** Любое управляющее (текстовое) сообщение канала. */
export const TunnelControl = Schema.Union([
  TunnelOpenHttp,
  TunnelOpenWs,
  TunnelHttpResponse,
  TunnelWsOpen,
  TunnelFailure,
]);
export type TunnelControl = typeof TunnelControl.Type;

const TunnelControlJson = Schema.fromJsonString(TunnelControl);
const encodeJson = Schema.encodeSync(TunnelControlJson);
const decodeJson = Schema.decodeUnknownOption(TunnelControlJson);

export const encodeTunnelControl = (message: TunnelControl): string =>
  encodeJson(message);

/** Текст кадра → управляющее сообщение; не JSON или не по схеме — `None`. */
export const decodeTunnelControl = (
  text: string,
): Option.Option<TunnelControl> => decodeJson(text);
