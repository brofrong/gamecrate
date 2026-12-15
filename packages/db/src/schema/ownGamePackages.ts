// Пакеты игр «Из ящика»: версии архива в S3 и их копии по местам (серверы, общая библиотека).
import {
  ownArchiveFormats,
  ownCopyStates,
  ownVersionStates,
} from "@cg/rpc/literals";
import {
  bigint,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { ownGames } from "./library";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Версия пакета: архив `objectKey` в бакете пакетов. `seq` растёт с 1 на игру, `version` —
 * имя каталога на месте. `sha256` и `uploadedAt` пишутся, когда загрузка закрыта и объект
 * перечитан; `s3UploadId` — незакрытая multipart-загрузка.
 */
export const ownGameVersions = pgTable(
  "own_game_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: integer("app_id")
      .notNull()
      .references(() => ownGames.appId, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    version: text("version").notNull(),
    objectKey: text("object_key").notNull(),
    format: text("format", { enum: ownArchiveFormats }).notNull(),
    fileName: text("file_name").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256"),
    command: text("command").notNull().default(""),
    state: text("state", { enum: ownVersionStates }).notNull(),
    s3UploadId: text("s3_upload_id"),
    uploadedAt: timestamptz("uploaded_at"),
    error: text("error"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("own_game_versions_app_seq_key").on(t.appId, t.seq),
    unique("own_game_versions_app_version_key").on(t.appId, t.version),
  ],
);

/** Место копии общей библиотеки облачных серверов; остальные места — `workers.id`. */
export const SHARED_PLACE = "shared";

/**
 * Копия версии на месте. `writerId` — воркер, который сейчас раскладывает или удаляет копию
 * (для общей библиотеки это не само место). FK на `workers` нет: строку места оркестратор
 * убирает сам, когда сервера больше нет. `space*` — место в общей библиотеке, как у
 * установок: запрос агента и разрешение оркестратора.
 */
export const ownGameCopies = pgTable(
  "own_game_copies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    versionId: uuid("version_id")
      .notNull()
      .references(() => ownGameVersions.id, { onDelete: "cascade" }),
    place: text("place").notNull(),
    state: text("state", { enum: ownCopyStates }).notNull(),
    error: text("error"),
    writerId: text("writer_id"),
    spaceBytes: bigint("space_bytes", { mode: "number" }),
    spaceRequestedAt: timestamptz("space_requested_at"),
    spaceGrantedAt: timestamptz("space_granted_at"),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [unique("own_game_copies_version_place_key").on(t.versionId, t.place)],
);
