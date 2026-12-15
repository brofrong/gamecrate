import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { ownCopyStates, ownVersionStates } from "../literals";
import {
  OwnGameCommand,
  OwnGameControl,
  OwnGameImages,
  OwnGameSlug,
  OwnGameSource,
} from "../ownGames";
import { Requirements } from "./games";

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Name = Schema.String.check(Schema.isMinLength(1));

/**
 * `uploadedParts` — сколько частей незавершённой загрузки уже в S3. `uploadedAt` — когда части
 * собраны в объект: `uploading` с ним уже не досылается, а ждёт проверки хеша.
 */
export const AdminOwnGameVersion = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  state: Schema.Literals(ownVersionStates),
  sizeBytes: Schema.Number,
  fileName: Schema.String,
  uploadedParts: NonNegativeInt,
  uploadedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  error: Schema.NullOr(Schema.String),
});
export type AdminOwnGameVersion = typeof AdminOwnGameVersion.Type;

/** `place` — id сервера или `"shared"`, `placeName` — имя сервера или «Общая библиотека». */
export const AdminOwnGameCopy = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  place: Schema.String,
  placeName: Schema.String,
  state: Schema.Literals(ownCopyStates),
  error: Schema.NullOr(Schema.String),
});
export type AdminOwnGameCopy = typeof AdminOwnGameCopy.Type;

/**
 * Страница игры в админке. `version: null` — готовой версии ещё нет; `requirements: null` —
 * строки требований нет.
 */
export const AdminOwnGameDetail = Schema.Struct({
  appId: Schema.Int,
  slug: Schema.String,
  name: Schema.String,
  version: Schema.NullOr(Schema.String),
  published: Schema.Boolean,
  description: Schema.String,
  controls: Schema.Array(OwnGameControl),
  source: Schema.NullOr(OwnGameSource),
  images: OwnGameImages,
  requirements: Schema.NullOr(Requirements),
  versions: Schema.Array(AdminOwnGameVersion),
  copies: Schema.Array(AdminOwnGameCopy),
});
export type AdminOwnGameDetail = typeof AdminOwnGameDetail.Type;

export const ownGamesRpcs = {
  get: Rpc.make("admin.ownGames.get", {
    payload: Schema.Struct({ appId: Schema.Int }),
    success: Schema.Union([AdminOwnGameDetail, Schema.Literal("notFound")]),
  }),
  // Игра создаётся скрытой и без версии; `slug` потом не меняется — он в путях пакета.
  create: Rpc.make("admin.ownGames.create", {
    payload: Schema.Struct({ name: Name, slug: OwnGameSlug }),
    success: Schema.Union([
      Schema.Struct({ appId: Schema.Int }),
      Schema.Literal("slugTaken"),
    ]),
  }),
  // Сразу действует для игроков, без новой версии; картинки, на которые карточка больше
  // не ссылается, удаляются из S3.
  saveCard: Rpc.make("admin.ownGames.saveCard", {
    payload: Schema.Struct({
      appId: Schema.Int,
      name: Name,
      description: Schema.String,
      controls: Schema.Array(OwnGameControl),
      source: Schema.NullOr(OwnGameSource),
      images: OwnGameImages,
    }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
  // `badFormat` — имя файла не из `ownArchiveFormats`, `tooLarge` — больше
  // `OWN_ARCHIVE_MAX_BYTES`. Части шлются отдельным HTTP-маршрутом, не по RPC.
  startUpload: Rpc.make("admin.ownGames.startUpload", {
    payload: Schema.Struct({
      appId: Schema.Int,
      fileName: Schema.String,
      sizeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      command: OwnGameCommand,
    }),
    success: Schema.Union([
      Schema.Struct({ versionId: Schema.String, partBytes: Schema.Int }),
      Schema.Literals(["notFound", "tooLarge", "badFormat"]),
    ]),
  }),
  // Для «Продолжить»: браузер досылает части, которых нет в `parts`.
  uploadStatus: Rpc.make("admin.ownGames.uploadStatus", {
    payload: Schema.Struct({ versionId: Schema.String }),
    success: Schema.Union([
      Schema.Struct({
        parts: Schema.Array(Schema.Int),
        partBytes: Schema.Int,
        sizeBytes: Schema.Int,
        fileName: Schema.String,
      }),
      Schema.Literal("notFound"),
    ]),
  }),
  // `ok` — загрузка закрыта, версия станет `ready` после проверки хеша.
  completeUpload: Rpc.make("admin.ownGames.completeUpload", {
    payload: Schema.Struct({ versionId: Schema.String }),
    success: Schema.Literals(["ok", "missingParts", "notFound"]),
  }),
  // Нет загрузки — тоже `ok`: повтор отмены не ошибка.
  cancelUpload: Rpc.make("admin.ownGames.cancelUpload", {
    payload: Schema.Struct({ versionId: Schema.String }),
    success: Schema.Literal("ok"),
  }),
  // Только помечает копию `placing`: раскладывает оркестратор.
  retryCopy: Rpc.make("admin.ownGames.retryCopy", {
    payload: Schema.Struct({ copyId: Schema.String }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
  // Только снимает с публикации и помечает: копии, объекты S3 и строки убирает
  // оркестратор после конца сессий.
  delete: Rpc.make("admin.ownGames.delete", {
    payload: Schema.Struct({ appId: Schema.Int }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
};
