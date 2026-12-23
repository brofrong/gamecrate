// Коллекции веб-API Steam не отдаёт: они есть лишь в файлах клиента. Читаются после закрытия
// Steam — до этого файлы не дописаны.
import {
  type SteamCollection,
  type SteamLibrary,
  steamLibraryLimits,
} from "@cg/rpc";
import { Cause, Duration, Effect, Option, Schema } from "effect";
import { DockerClient } from "../DockerClient";
import {
  accountIds,
  localConfigPath,
  readHomeFile,
  STEAM_ID64_BASE,
  USERDATA_DIR,
} from "./seedContainer";
import { getPath, parseVdf } from "./vdf";

/** Сессия ждёт сохранения профиля: коллекции не стоят долгой задержки. */
const READ_TIMEOUT = Duration.seconds(15);

const collectionsPath = (accountId: string) =>
  `${USERDATA_DIR}/${accountId}/config/cloudstorage/cloud-storage-namespace-1.json`;

const KEY_PREFIX = "user-collections.";
/** «Скрытые»: игрок убрал их с глаз, наружу не отдаём. */
const HIDDEN_ID = "hidden";

/** Ярлыки сторонних игр лежат там же с номерами больше int32. */
const isAppId = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) > 0 && Number(value) < 2 ** 31;

const StoredEntries = Schema.fromJsonString(
  Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown])),
);
const StoredEntry = Schema.Struct({
  is_deleted: Schema.optional(Schema.Boolean),
  value: Schema.String,
});
const StoredCollection = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    added: Schema.optional(Schema.Array(Schema.Unknown)),
    removed: Schema.optional(Schema.Array(Schema.Unknown)),
    filterSpec: Schema.optional(Schema.Unknown),
  }),
);

/** Нулевой символ и половинки суррогатных пар Postgres в jsonb не принимает. */
const cleanText = (text: string) => text.replaceAll("\0", "").toWellFormed();

/**
 * `undefined` — файл не разобран или пуст (до первой синхронизации Steam пишет `[]`). Удалённые, скрытые и динамические (`filterSpec`: состав
 * считает сам клиент) коллекции пропускаются, как и отдельные нечитаемые.
 */
export const parseCollections = (
  text: string,
): ReadonlyArray<SteamCollection> | undefined => {
  const entries = Option.getOrUndefined(
    Schema.decodeUnknownOption(StoredEntries)(text),
  );
  if (entries === undefined || entries.length === 0) return undefined;
  let appsLeft: number = steamLibraryLimits.apps;
  const collections: Array<SteamCollection> = [];
  for (const [key, raw] of entries) {
    if (collections.length === steamLibraryLimits.collections) break;
    if (!key.startsWith(KEY_PREFIX)) continue;
    const entry = Option.getOrUndefined(
      Schema.decodeUnknownOption(StoredEntry)(raw),
    );
    if (entry === undefined || entry.is_deleted === true) continue;
    const stored = Option.getOrUndefined(
      Schema.decodeUnknownOption(StoredCollection)(entry.value),
    );
    if (stored === undefined || stored.filterSpec !== undefined) continue;
    const id = cleanText(stored.id);
    if (
      id === HIDDEN_ID ||
      id === "" ||
      id.length > steamLibraryLimits.idLength
    )
      continue;
    const name = [...cleanText(stored.name).trim()]
      .slice(0, steamLibraryLimits.nameLength)
      .join("");
    if (name === "") continue;
    const removed = new Set(stored.removed);
    const appIds = [...new Set(stored.added)]
      .filter(isAppId)
      .filter((appId) => !removed.has(appId))
      .slice(0, appsLeft);
    appsLeft -= appIds.length;
    collections.push({ id, name, appIds });
  }
  return collections;
};

/** appId → секунды Unix; `undefined` — файл не разобран. */
export const parseLastPlayed = (
  text: string,
): Record<string, number> | undefined => {
  const tree = parseVdf(text);
  if (tree === undefined) return undefined;
  const apps = getPath(tree, [
    "UserLocalConfigStore",
    "Software",
    "Valve",
    "Steam",
    "apps",
  ]);
  const lastPlayed: Record<string, number> = {};
  if (apps === undefined || typeof apps === "string") return lastPlayed;
  for (const app of apps.slice(0, steamLibraryLimits.apps)) {
    if (typeof app.value === "string" || !isAppId(Number(app.key))) continue;
    const seconds = Number(getPath(app.value, ["LastPlayed"]));
    // Секунды int32 — граница здравого смысла: мусорная дата встала бы первой навсегда.
    if (Number.isInteger(seconds) && seconds > 0 && seconds < 2 ** 31)
      lastPlayed[app.key] = seconds;
  }
  return lastPlayed;
};

const logReadFailure =
  (container: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Reading Steam collections failed", {
              container,
              error: Cause.pretty(cause),
            }).pipe(Effect.as(undefined)),
      ),
    );

/** Не падает: без коллекций профиль всё равно должен сохраниться. */
export const readSteamLibraries = (
  container: string,
): Effect.Effect<ReadonlyArray<SteamLibrary>, never, DockerClient> =>
  Effect.gen(function* () {
    const libraries: Array<SteamLibrary> = [];
    const read = (path: string) =>
      readHomeFile(container, path).pipe(logReadFailure(container));
    const accounts = yield* accountIds(container);
    for (const accountId of accounts.slice(0, steamLibraryLimits.accounts)) {
      const stored = yield* read(collectionsPath(accountId));
      const config = yield* read(localConfigPath(accountId));
      const collections =
        stored === undefined ? undefined : parseCollections(stored);
      const lastPlayed =
        config === undefined ? undefined : parseLastPlayed(config);
      if (collections === undefined && lastPlayed === undefined) continue;
      libraries.push({
        steamId: String(BigInt(accountId) + STEAM_ID64_BASE),
        ...(collections !== undefined ? { collections } : {}),
        ...(lastPlayed !== undefined ? { lastPlayed } : {}),
      });
    }
    return libraries;
  }).pipe(
    Effect.timeout(READ_TIMEOUT),
    logReadFailure(container),
    Effect.map((libraries) => libraries ?? []),
  );
