// Окна сессии спрашиваем у оркестратора по внутреннему relay (`/windows/<id>`), как и стрим:
// живое соединение с агентом сервера есть только у него. Владельца сессии проверяет вызывающий.
import {
  RELAY_SECRET_HEADER,
  SessionWindow,
  WindowsUnavailable,
} from "@cg/rpc";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { AppConfig } from "../config";

export interface SessionWindowsShape {
  /** С `focus` — сначала вывести это окно вперёд, список уже после. */
  readonly ask: (
    sessionId: string,
    focus?: string,
  ) => Effect.Effect<ReadonlyArray<SessionWindow>, WindowsUnavailable>;
}

export class SessionWindows extends Context.Service<
  SessionWindows,
  SessionWindowsShape
>()("@cg/api/SessionWindows") {
  static readonly layer: Layer.Layer<
    SessionWindows,
    never,
    HttpClient.HttpClient | AppConfig
  > = Layer.effect(
    SessionWindows,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const { orchestratorRelayUrl, relaySecret } = yield* AppConfig;

      const ask: SessionWindowsShape["ask"] = (sessionId, focus) => {
        const url = `${orchestratorRelayUrl}/windows/${sessionId}`;
        const request =
          focus === undefined
            ? HttpClientRequest.get(url)
            : HttpClientRequest.post(`${url}?focus=${focus}`);
        return client
          .execute(
            HttpClientRequest.setHeader(
              request,
              RELAY_SECRET_HEADER,
              Redacted.value(relaySecret),
            ),
          )
          .pipe(
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.flatMap(
              HttpClientResponse.schemaBodyJson(Schema.Array(SessionWindow)),
            ),
            Effect.timeout("15 seconds"),
            Effect.mapError(() => new WindowsUnavailable()),
          );
      };

      return SessionWindows.of({ ask });
    }),
  );
}
