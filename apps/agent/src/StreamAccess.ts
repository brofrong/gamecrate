// StreamAccess: защищённый режим Selkies 2.0.0 (secure mode), спека «Ссылка на
// сессию», задача 4. Агент сам заводит главный ключ (`SELKIES_MASTER_TOKEN`)
// и никогда не отдаёт его оркестратору; таблицу персональных токенов гостей
// выдаёт Selkies через `POST /api/tokens` этим ключом. `base` — адрес Selkies
// контейнера (`TunnelUpstream` в `SessionSupervisor.ts`), не прокси api.
import { randomBytes } from "node:crypto";
import type { StreamAccessEntry } from "@cg/rpc";
import { Duration, Effect, Redacted, Schema } from "effect";

/** Таймаут одного запроса `POST /api/tokens` (Selkies — локальный контейнер). */
export const POST_TOKENS_TIMEOUT = Duration.seconds(5);

/**
 * Главный ключ защищённого режима Selkies: 24 байта base64url, как
 * {@link import("./SessionSupervisor").sessionPassword}. Не совпадает с
 * `streamToken` оркестратора — это отдельный секрет, известный только
 * агенту и контейнеру этой сессии.
 */
export const streamMasterToken = (): string =>
  randomBytes(24).toString("base64url");

/**
 * Метка образа контейнера сессии (задача 1 «общая клавиатура»): Selkies
 * этого образа патчен — читает `kb_control` из таблицы `/api/tokens` и
 * пускает к клавиатуре несколько гостей одновременно. Агент не пишет эту
 * метку сам — она уже на образе; читается через `docker.inspect`
 * (`Config.Labels` сливает метки образа и контейнера), один раз при
 * старте/усыновлении сессии.
 */
export const SHARED_KEYBOARD_LABEL = "ru.gamecrate.selkies.shared-keyboard";

/** Тело `POST /api/tokens` Selkies: ключ — сам токен гостя. */
export type SelkiesTokenTable = Record<
  string,
  {
    readonly role: "controller" | "viewer";
    readonly slot: number | null;
    readonly mk_control: boolean;
    readonly kb_control: boolean;
  }
>;

/** `StreamAccessEntry[]` (оркестратор, задача 3) → таблица для `POST /api/tokens`. */
export const selkiesTokenTable = (
  tokens: ReadonlyArray<StreamAccessEntry>,
): SelkiesTokenTable => {
  const table: Record<string, SelkiesTokenTable[string]> = {};
  for (const entry of tokens)
    table[Redacted.value(entry.token)] = {
      role: entry.role,
      slot: entry.slot,
      mk_control: entry.mkControl,
      // Нет поля у старого оркестратора (задача 3 ещё не наполняет его) —
      // клавиатура не выдана этому токену.
      kb_control: entry.kbControl ?? false,
    };
  return table;
};

/**
 * `POST /api/tokens` ответил не 2xx (`status`) или подвели сеть/таймаут
 * (`message`). Ни ключ, ни токены таблицы в сообщение не попадают —
 * `message` несёт только причину сбоя сети/запроса.
 */
export class StreamAccessError extends Schema.TaggedError<StreamAccessError>()(
  "StreamAccessError",
  {
    status: Schema.optional(Schema.Number),
    message: Schema.optional(Schema.String),
  },
) {}

/**
 * Отдать Selkies (`base` — её адрес, без хвоста `/api/tokens`) всю таблицу
 * токенов главным ключом: `POST ${base}/api/tokens`, `Authorization: Bearer
 * <master>`, тело — JSON таблицы, таймаут {@link POST_TOKENS_TIMEOUT}.
 * Повтор — забота вызывающего (`SessionSupervisor` повторяет каждые
 * `READY_POLL` до дедлайна `READY_TIMEOUT`).
 */
export const postTokens = (
  base: string,
  master: string,
  table: SelkiesTokenTable,
): Effect.Effect<void, StreamAccessError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(`${base}/api/tokens`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${master}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(table),
          signal,
        }),
      catch: (error) =>
        new StreamAccessError({
          message: error instanceof Error ? error.message : String(error),
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: POST_TOKENS_TIMEOUT,
        orElse: () =>
          Effect.fail(new StreamAccessError({ message: "timeout" })),
      }),
    );
    if (!response.ok)
      return yield* Effect.fail(
        new StreamAccessError({ status: response.status }),
      );
  });
