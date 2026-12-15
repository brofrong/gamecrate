// Свои сборки — фанатские ПК-порты вне Steam.
import { Schema } from "effect";
import { ownArchiveFormats } from "./literals";

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * appId `>=` этого — своя сборка из `own_games`, а не Steam-приложение. Верхняя граница —
 * предел `Int32` (`AppId` везде кодируется как `Schema.Int`).
 */
export const OWN_APP_ID_MIN = 1_900_000_000;

export const isOwnAppId = (appId: number): boolean => appId >= OWN_APP_ID_MIN;

/** Предел архива пакета; api отвечает `tooLarge` до начала загрузки. */
export const OWN_ARCHIVE_MAX_BYTES = 100 * 1024 ** 3;

/** Размер части загрузки архива (последняя — остаток); не меньше 5 МиБ — минимума части S3 multipart. */
export const OWN_UPLOAD_PART_BYTES = 64 * 1024 ** 2;

export const OwnArchiveFormat = Schema.Literals(ownArchiveFormats);
export type OwnArchiveFormat = typeof OwnArchiveFormat.Type;

/** Формат по имени файла без учёта регистра; `.tgz` и прочее — `undefined` (агент распаковывает только эти). */
export const ownArchiveFormatOf = (
  fileName: string,
): OwnArchiveFormat | undefined => {
  const lower = fileName.toLowerCase();
  return ownArchiveFormats.find((format) => lower.endsWith(`.${format}`));
};

/** Целевой размер картинок карточки `[ширина, высота]`: браузер режет по центру до этой пропорции. */
export const OWN_IMAGE_SIZES = {
  cover: [600, 900],
  header: [920, 430],
  hero: [1920, 620],
  screenshot: [1920, 1080],
} as const;

/**
 * Команда запуска внутри пакета: путь к файлу и аргументы, пустая — в архиве свой `run`.
 * Агент вписывает её в `run` (`cd` в папку файла и `exec`), поэтому одна строка, а путь
 * не выходит из пакета: без ведущего `/` и сегментов `..`. Аргументы не проверяются.
 */
export const OwnGameCommand = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.makeFilter((command) => {
    if (/\p{Cc}/u.test(command)) return "команда — одна строка";
    const path = command.trim().split(/\s+/)[0] ?? "";
    if (path.startsWith("/")) return "путь внутри пакета, без ведущего /";
    if (path.split("/").includes("..")) return "путь без ..";
    return true;
  }),
);
export type OwnGameCommand = typeof OwnGameCommand.Type;

/** Имя картинки в S3 — начало её SHA-256 (`imageKey` в api). */
export const OWN_IMAGE_FILE = /^[0-9a-f]{16}\.jpg$/;

/**
 * Имена файлов картинок карточки в S3 (не адреса); `null` — картинки нет. Адреса отдаёт
 * `ownGameAssetUrl`.
 */
export const OwnGameImages = Schema.Struct({
  cover: Schema.NullOr(Schema.String.check(Schema.isPattern(OWN_IMAGE_FILE))),
  header: Schema.NullOr(Schema.String.check(Schema.isPattern(OWN_IMAGE_FILE))),
  hero: Schema.NullOr(Schema.String.check(Schema.isPattern(OWN_IMAGE_FILE))),
  screenshots: Schema.Array(
    Schema.String.check(Schema.isPattern(OWN_IMAGE_FILE)),
  ),
});
export type OwnGameImages = typeof OwnGameImages.Type;

/**
 * Адрес картинки у api: имя из `OwnGameImages` или `cover.jpg`/`header.jpg`/`hero.jpg` —
 * текущая картинка этого вида.
 */
export const ownGameAssetUrl = (appId: number, file: string): string =>
  `/own-games/${appId}/${file}`;

/** Идёт в пути и метки контейнера; без `,`, `:` и пробела — они ломают bind-монтирование (`источник:цель:ro`). */
export const OwnGameSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/),
);
export type OwnGameSlug = typeof OwnGameSlug.Type;

const TRANSLIT: Readonly<Record<string, string>> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "yo",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};

/** Предложение `slug` по названию; всегда проходит `OwnGameSlug`. */
export const slugFromName = (name: string): string => {
  const slug = [...name.toLowerCase()]
    .map((char) => TRANSLIT[char] ?? char)
    .join("")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return slug === "" ? "game" : slug;
};

/** Без `,`, `:` и пробела: путь `<GAMES_DIR>/<slug>/<version>/` идёт в bind-монтирование сессии. */
export const OwnGameVersion = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
);
export type OwnGameVersion = typeof OwnGameVersion.Type;

/** `WorkerStats.ownGames` — что есть на воркере, `StartSession.ownGame` — что запустить. */
export const OwnGamePackage = Schema.Struct({
  slug: OwnGameSlug,
  version: OwnGameVersion,
});
export type OwnGamePackage = typeof OwnGamePackage.Type;

/** Строка таблицы «Управление» на странице игры: действие и обе раскладки ввода. */
export const OwnGameControl = Schema.Struct({
  action: Schema.String,
  keyboard: Schema.String,
  gamepad: Schema.String,
});
export type OwnGameControl = typeof OwnGameControl.Type;

/** Ссылка на исходники фанатского порта («Фанатский ПК-порт» → upstream). */
export const OwnGameSource = Schema.Struct({
  label: Schema.String,
  url: Schema.String,
});
export type OwnGameSource = typeof OwnGameSource.Type;

/**
 * Старый `games/<slug>/game.json`: читается только при импорте в базу. `site.screenshots`
 * здесь — имена файлов, адреса отдаёт `OwnGameInfo`.
 */
export const OwnGameManifest = Schema.Struct({
  appId: Schema.Int.check(
    Schema.isBetween({ minimum: OWN_APP_ID_MIN, maximum: 2147483647 }),
  ),
  slug: OwnGameSlug,
  name: Schema.String,
  version: OwnGameVersion,
  /** Исполняемый файл внутри пакета, например `soh.elf`. */
  binary: Schema.String.check(Schema.isPattern(/^[^/]+$/)),
  upstream: Schema.Struct({
    repo: Schema.String,
    ref: Schema.String,
  }),
  /**
   * Входные файлы сборки, не профили ввода: `name` — обязательный `deploy/add-game.sh
   * --input <name>=<путь>`, сборщик видит `/input/<name>` (у SoH — ROM, из него
   * `build.sh` извлекает `oot.o2r`). Сами файлы не попадают ни в пакет, ни в git.
   */
  inputs: Schema.Array(
    Schema.Struct({ name: OwnGameSlug, label: Schema.String }),
  ),
  site: Schema.Struct({
    description: Schema.String,
    controls: Schema.Array(OwnGameControl),
    source: OwnGameSource,
    screenshots: Schema.Array(
      Schema.String.check(Schema.isPattern(/^[a-z0-9-]+\.jpg$/)),
    ),
  }),
  requirements: Schema.Struct({
    minVramBytes: NonNegativeInt,
    minRamBytes: NonNegativeInt,
    minCpuThreads: NonNegativeInt,
  }),
});
export type OwnGameManifest = typeof OwnGameManifest.Type;

/**
 * `GameView.own`: `screenshots` — адреса (`ownGameAssetUrl`), `source: null` — сборка не
 * фанатский порт. `published: false` видит только админ.
 */
export const OwnGameInfo = Schema.Struct({
  description: Schema.String,
  controls: Schema.Array(OwnGameControl),
  source: Schema.NullOr(OwnGameSource),
  screenshots: Schema.Array(Schema.String),
  published: Schema.Boolean,
});
export type OwnGameInfo = typeof OwnGameInfo.Type;
