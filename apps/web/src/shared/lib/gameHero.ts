// Картинки Steam у себя не храним. У своей игры (`isOwnAppId`) картинки — наши, статикой
// сайта `/own-games/<appId>/`.
// У игры EGS (`isEgsAppId`) угадать Steam CDN нельзя — appId искусственный;
// картинку берёт вызывающий код из `GameView.egs.heroUrl`/`LibraryEntry.coverUrl`.
import { isEgsAppId, isOwnAppId, ownGameAssetUrl } from "@cg/rpc";

/** Широкая картинка шапки `library_hero.jpg` (не у всех игр есть — запас `headerUrl`). */
export const heroUrl = (appId: number): string | null => {
  if (isEgsAppId(appId)) return null;
  return isOwnAppId(appId)
    ? ownGameAssetUrl(appId, "hero.jpg")
    : `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_hero.jpg`;
};

/** Вертикальная обложка `library_600x900.jpg` (экран загрузки сессии). */
export const coverUrl = (appId: number): string | null => {
  if (isEgsAppId(appId)) return null;
  return isOwnAppId(appId)
    ? ownGameAssetUrl(appId, "cover.jpg")
    : `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`;
};

/**
 * Горизонтальная шапка `header.jpg` — основная картинка обложки. У EGS её нет: адрес вышел бы
 * несуществующим, вызывающий проверяет `isEgsAppId` сам.
 */
export const headerUrl = (appId: number) =>
  isOwnAppId(appId)
    ? ownGameAssetUrl(appId, "header.jpg")
    : `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/header.jpg`;

export const storeUrl = (appId: number) =>
  `https://store.steampowered.com/app/${appId}`;
