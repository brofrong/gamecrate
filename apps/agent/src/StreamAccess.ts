// Защищённый режим Selkies 2.0.0: главный ключ (`SELKIES_MASTER_TOKEN`) агент
// заводит сам и оркестратору не отдаёт; таблицу токенов гостей отдаёт Selkies
// этим ключом. `base` — адрес Selkies контейнера (`TunnelUpstream`), не прокси api.
import { randomBytes } from "node:crypto";
import type { StreamAccessEntry } from "@cg/rpc";
import { Duration, Effect, Redacted, Schema } from "effect";

/** Короткий: Selkies — локальный контейнер. */
export const POST_TOKENS_TIMEOUT = Duration.seconds(5);

/**
 * Не `streamToken` оркестратора: отдельный секрет, известный только агенту и
 * контейнеру этой сессии.
 */
export const streamMasterToken = (): string =>
  randomBytes(24).toString("base64url");

/**
 * Метка на образе: его Selkies патчен — читает `kb_control` и пускает к
 * клавиатуре несколько гостей. Агент её не ставит, а читает через
 * `docker.inspect` (`Config.Labels` сливает метки образа и контейнера) один раз
 * при старте или усыновлении сессии.
 */
export const SHARED_KEYBOARD_LABEL = "ru.gamecrate.selkies.shared-keyboard";

/** Ключ — сам токен гостя. */
export type SelkiesTokenTable = Record<
  string,
  {
    readonly role: "controller" | "viewer";
    readonly slot: number | null;
    readonly mk_control: boolean;
    readonly kb_control: boolean;
  }
>;

export const selkiesTokenTable = (
  tokens: ReadonlyArray<StreamAccessEntry>,
): SelkiesTokenTable => {
  const table: Record<string, SelkiesTokenTable[string]> = {};
  for (const entry of tokens)
    table[Redacted.value(entry.token)] = {
      role: entry.role,
      slot: entry.slot,
      mk_control: entry.mkControl,
      // Старый оркестратор поле не присылает: клавиатура не выдана.
      kb_control: entry.kbControl ?? false,
    };
  return table;
};

/** Ни ключ, ни токены таблицы в `message` не попадают — только причина сбоя сети. */
export class StreamAccessError extends Schema.TaggedError<StreamAccessError>()(
  "StreamAccessError",
  {
    status: Schema.optional(Schema.Number),
    message: Schema.optional(Schema.String),
  },
) {}

/**
 * Таблица уходит целиком. Повторы — забота вызывающего: `supervisor/streamAccess.ts`
 * повторяет каждые `READY_POLL` до `READY_TIMEOUT`.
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
