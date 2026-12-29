// Адреса картинок игры по порядку: не загрузилась первая — берётся следующая. У своей игры
// (`isOwnAppId`) картинка наша. Для Steam первым идёт адрес на CDN, собранный по appId; у новых
// игр в пути хеш и там 404 — тогда настоящий адрес находит api (`steamArtUrl`).
// У игры EGS (`isEgsAppId`) appId искусственный, список пуст: картинку берёт вызывающий код
// из `GameView.egs.heroUrl`/`LibraryEntry.coverUrl`.
import {
  isEgsAppId,
  isOwnAppId,
  ownGameAssetUrl,
  type SteamArtKind,
  steamArtUrl,
} from "@cg/rpc";

const steamFiles: Readonly<Record<SteamArtKind, string>> = {
  header: "header.jpg",
  hero: "library_hero.jpg",
  cover: "library_600x900.jpg",
};

const artUrls = (appId: number, kind: SteamArtKind): ReadonlyArray<string> => {
  if (isEgsAppId(appId)) return [];
  if (isOwnAppId(appId)) return [ownGameAssetUrl(appId, `${kind}.jpg`)];
  return [
    `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/${steamFiles[kind]}`,
    steamArtUrl(appId, kind),
  ];
};

/** Широкая картинка шапки (не у всех игр есть — запас `headerUrls`). */
export const heroUrls = (appId: number) => artUrls(appId, "hero");

/** Вертикальная обложка. */
export const coverUrls = (appId: number) => artUrls(appId, "cover");

/** Горизонтальная шапка — основная картинка обложки. */
export const headerUrls = (appId: number) => artUrls(appId, "header");

export const storeUrl = (appId: number) =>
  `https://store.steampowered.com/app/${appId}`;
