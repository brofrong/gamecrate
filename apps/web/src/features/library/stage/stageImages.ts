import { type GameView, isEgsAppId } from "@cg/rpc";
import { headerUrl, heroUrl } from "@/shared/lib/gameHero";

/**
 * Картинки сцены по порядку: не загрузилась первая — берётся следующая. Адрес по appId стоит
 * первым, чтобы картинка не ждала ответа `library.game` и не менялась после него.
 */
export function stageImages(
  appId: number,
  game: GameView | undefined,
): ReadonlyArray<string> {
  const urls = isEgsAppId(appId)
    ? [game?.egs?.heroUrl, game?.coverUrl]
    : [
        heroUrl(appId),
        game?.store?.heroUrl,
        game?.store?.headerUrl,
        headerUrl(appId),
      ];
  return [
    ...new Set(urls.filter((url): url is string => !!url && url.length > 0)),
  ];
}
