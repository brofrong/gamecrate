// Свои сборки — фанатские ПК-порты вне Steam.
import { Schema } from "effect";

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * appId `>=` этого — своя сборка из `own_games`, а не Steam-приложение. Верхняя граница —
 * предел `Int32` (`AppId` везде кодируется как `Schema.Int`).
 */
export const OWN_APP_ID_MIN = 1_900_000_000;

export const isOwnAppId = (appId: number): boolean => appId >= OWN_APP_ID_MIN;

/** `header.jpg`/`hero.jpg`/`cover.jpg` и `site.screenshots`; сайт отдаёт их статикой, без api. */
export const ownGameAssetUrl = (appId: number, file: string): string =>
  `/own-games/${appId}/${file}`;

/** Идёт в пути и метки контейнера; без `,`, `:` и пробела — они ломают bind-монтирование (`источник:цель:ro`). */
export const OwnGameSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/),
);
export type OwnGameSlug = typeof OwnGameSlug.Type;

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

/** Файл в репозитории, один на игру. `site.screenshots` здесь — имена файлов, адреса отдаёт `OwnGameInfo`. */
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

/** `GameView.own`: как `OwnGameManifest.site`, но `screenshots` — уже адреса (`ownGameAssetUrl`). */
export const OwnGameInfo = Schema.Struct({
  description: Schema.String,
  controls: Schema.Array(OwnGameControl),
  source: OwnGameSource,
  screenshots: Schema.Array(Schema.String),
});
export type OwnGameInfo = typeof OwnGameInfo.Type;
