// Синхронизация библиотеки Epic Games Store игрока (план «Epic Games Store», задача 8): список
// купленных игр (`assets`) → каталог (`catalogItems`, только для новых записей или устаревших
// каталожных карточек) → каталог сервера (`upsertEgsGames`, задача 2) → владение игрока
// и отметка об успехе (`replaceUserEgsGames`, задача 2, одной транзакцией). Классификация
// (что из `assets` вообще считается игрой) и выбор обложки/героя — чистые функции ниже, без
// эффектов, чтобы их было легко проверить отдельно от HTTP/БД.
import { Db, type EgsGameUpsert, egsGamesByName, replaceUserEgsGames, upsertEgsGames } from "@cg/db";
import { Duration, Effect } from "effect";
import { EpicClient, type EpicAsset, type EpicCatalogItem, EpicError } from "./EpicClient";
import * as EpicRepo from "./EpicRepo";
import { EpicTokenError, EpicTokens } from "./EpicTokens";

/**
 * Карточка каталога Epic (`item`) не считается игрой для нашей библиотеки:
 * `namespace === "ue"` — ассеты Unreal Engine, не игра; `item` не пришёл
 * (не нашёлся в ответе каталога); `mainGameItem` указывает на другую запись
 * — это DLC; в `categories` нет ни `games`, ни `applications` — служебная
 * запись (например, саундтрек). Иначе — игра: ветка `"game"` несёт и сам
 * `item` (чтобы вызывающей стороне не нужны были нигде non-null проверки),
 * `thirdParty` — сторонний лаунчер из `ThirdPartyManagedApp` (у нас такую не
 * запустить, см. `egsNotRunnable` в `packages/db/src/egs.ts`), `null` — своя.
 */
export const classifyCatalogItem = (
  asset: EpicAsset,
  item: EpicCatalogItem | undefined,
):
  | { readonly kind: "game"; readonly thirdParty: string | null; readonly item: EpicCatalogItem }
  | { readonly kind: "skip" } => {
  if (asset.namespace === "ue") return { kind: "skip" };
  if (item === undefined) return { kind: "skip" };
  if (item.mainGameItemId !== null) return { kind: "skip" };
  if (!item.categories.includes("games") && !item.categories.includes("applications"))
    return { kind: "skip" };
  return { kind: "game", thirdParty: item.thirdParty, item };
};

/**
 * Обложка (вертикальная) и герой (широкая) карточки игры из набора картинок
 * каталога Epic: первый найденный тип по приоритету, нет ни одного — `null`
 * (страница игры покажет заглушку).
 */
export const pickImages = (
  keyImages: EpicCatalogItem["keyImages"],
): { readonly coverUrl: string | null; readonly heroUrl: string | null } => {
  const urlOf = (type: string) => keyImages.find((image) => image.type === type)?.url;
  return {
    coverUrl: urlOf("DieselGameBoxTall") ?? urlOf("OfferImageTall") ?? null,
    heroUrl: urlOf("DieselGameBox") ?? urlOf("OfferImageWide") ?? urlOf("DieselStoreFrontWide") ?? null,
  };
};

/** Каталожная карточка (`title`/`description`/обложка/…) считается свежей это время после взятия. */
export const CATALOG_TTL = Duration.days(7);

/** Разбивает список на кусочки не больше `size` (запрос каталога — до 50 ID за раз). */
const chunk = <T>(items: ReadonlyArray<T>, size: number): ReadonlyArray<ReadonlyArray<T>> => {
  const result: Array<ReadonlyArray<T>> = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
};

const CATALOG_BATCH_SIZE = 50;

/**
 * Синхронизирует библиотеку Epic игрока: берёт список купленных ассетов,
 * обновляет каталожные карточки только тех, что новые или старше
 * `CATALOG_TTL` (запрос на `namespace`, пачками до `CATALOG_BATCH_SIZE`
 * ID), заводит/обновляет игры каталога сервера и владение игрока,
 * отмечает успех. DLC и прочие записи, не прошедшие `classifyCatalogItem`,
 * в библиотеку не попадают.
 *
 * `accountId` привязки читается до первого запроса к Epic: владение пишется,
 * только если к концу синхронизации привязка та же (`replaceUserEgsGames`
 * проверяет под замком строки). Отвязали или перепривязали на другой аккаунт,
 * пока шли запросы, — ничего не пишем и успех не отмечаем, `games: 0`.
 */
export const syncLibrary = (
  userId: string,
  now: Date,
): Effect.Effect<{ readonly games: number }, EpicTokenError | EpicError, EpicTokens | EpicClient | Db> =>
  Effect.gen(function* () {
    const tokens = yield* EpicTokens;
    const client = yield* EpicClient;
    const account = yield* EpicRepo.accountOf(userId);
    if (account === undefined) return { games: 0 };
    const accessToken = yield* tokens.accessToken(userId);
    const assets = yield* client.assets(accessToken);

    const known = yield* egsGamesByName(assets.map((asset) => asset.appName));
    const knownByName = new Map(known.map((row) => [row.appName, row]));

    const staleBefore = new Date(now.getTime() - Duration.toMillis(CATALOG_TTL));
    const needsCatalog = new Set(
      assets
        .filter((asset) => {
          const row = knownByName.get(asset.appName);
          return row === undefined || row.catalogFetchedAt === null || row.catalogFetchedAt < staleBefore;
        })
        .map((asset) => asset.appName),
    );

    const byNamespace = new Map<string, Array<string>>();
    for (const asset of assets) {
      if (!needsCatalog.has(asset.appName)) continue;
      // Ассеты Unreal Engine (`namespace === "ue"`) `classifyCatalogItem`
      // всегда пропускает — не тратим запрос каталога на их `catalogItemId`.
      if (asset.namespace === "ue") continue;
      const ids = byNamespace.get(asset.namespace) ?? [];
      ids.push(asset.catalogItemId);
      byNamespace.set(asset.namespace, ids);
    }

    const itemsById = new Map<string, EpicCatalogItem>();
    for (const [namespace, ids] of byNamespace) {
      for (const batch of chunk([...new Set(ids)], CATALOG_BATCH_SIZE)) {
        const items = yield* client.catalogItems(accessToken, namespace, batch);
        for (const item of items) itemsById.set(item.id, item);
      }
    }

    const entries: Array<EgsGameUpsert> = [];
    for (const asset of assets) {
      if (!needsCatalog.has(asset.appName)) {
        // Каталог не старше `CATALOG_TTL` — уже был игрой при прошлой
        // синхронизации (иначе бы не попал в `egs_games`), обновляем только
        // версию сборки.
        entries.push({
          appName: asset.appName,
          namespace: asset.namespace,
          catalogItemId: asset.catalogItemId,
          buildVersion: asset.buildVersion,
        });
        continue;
      }
      const item = itemsById.get(asset.catalogItemId);
      if (item === undefined && knownByName.has(asset.appName)) {
        // Карточка не пришла в ответе каталога (например, Epic ответил не на
        // весь список запрошенных id), хотя игра уже есть в библиотеке —
        // не теряем владение, обновляем только версию сборки; каталожные
        // поля (и `catalogFetchedAt`) не трогаем, следующая синхронизация
        // попробует взять карточку снова (она всё ещё "старая"/отсутствует).
        entries.push({
          appName: asset.appName,
          namespace: asset.namespace,
          catalogItemId: asset.catalogItemId,
          buildVersion: asset.buildVersion,
        });
        continue;
      }
      const classified = classifyCatalogItem(asset, item);
      if (classified.kind === "skip") continue;
      const { coverUrl, heroUrl } = pickImages(classified.item.keyImages);
      entries.push({
        appName: asset.appName,
        namespace: asset.namespace,
        catalogItemId: asset.catalogItemId,
        buildVersion: asset.buildVersion,
        catalog: {
          title: classified.item.title,
          description: classified.item.description,
          developer: classified.item.developer,
          coverUrl,
          heroUrl,
          thirdParty: classified.thirdParty,
        },
      });
    }

    const upserted = yield* upsertEgsGames(entries, now);
    const appIds = entries
      .map((entry) => upserted.get(entry.appName))
      .filter((appId): appId is number => appId !== undefined);

    const written = yield* replaceUserEgsGames(userId, account.accountId, appIds, now);
    return { games: written ? appIds.length : 0 };
  });
