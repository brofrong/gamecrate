import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";
import { EpicAccountState } from "./egs";
import { OwnGameInfo } from "./ownGames";

/**
 * Тир совместимости ProtonDB. `"pending"` — ProtonDB не знает игру (404),
 * вернул неизвестное значение, недоступен или ответил не вовремя.
 */
export const ProtonTier = Schema.Literals([
  "platinum",
  "gold",
  "silver",
  "bronze",
  "borked",
  "pending",
]);
export type ProtonTier = typeof ProtonTier.Type;

/** Steam Web API недоступен: ключ неверный (403), превышен лимит (429) или сеть/5xx. */
export class SteamUnavailable extends Schema.TaggedError<SteamUnavailable>()(
  "SteamUnavailable",
  {
    reason: Schema.Literals(["unauthorized", "rate_limited", "unavailable"]),
  },
) {}

export const tierLabel: Record<ProtonTier, string> = {
  platinum: "Работает идеально",
  gold: "Работает после мелких настроек",
  silver: "Работает с недочётами",
  bronze: "Запускается, но играть тяжело",
  borked: "Скорее всего не запустится",
  pending: "Нет данных",
};

/** Установлена ли игра на сервере стриминга; `percent: null` — доля пока неизвестна. */
export const CloudStatus = Schema.Union([
  Schema.TaggedStruct("Ready", {}),
  Schema.TaggedStruct("Installing", {
    percent: Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    ),
  }),
  Schema.TaggedStruct("Missing", {}),
]);
export type CloudStatus = typeof CloudStatus.Type;

export type SteamArtKind = "header" | "hero" | "cover";

/** Адрес у api, который ведёт на настоящую картинку Steam: у новых игр в её пути хеш. */
export const steamArtUrl = (appId: number, kind: SteamArtKind): string =>
  `/steam-art/${appId}/${kind}.jpg`;

/**
 * `coverUrl` — вертикальная обложка Steam (`library_600x900_2x.jpg`), запасная —
 * `header.jpg`. `lastPlayedAt` — ISO 8601 последнего запуска: у нас
 * (не-failed сессия) или в Steam, что позже; null — не играл.
 * `notRunnable` — текст вместо кнопки запуска (часть игр EGS несовместима с Proton).
 * `hidden` — своя игра снята с публикации; такую запись получает только админ.
 */
export const LibraryEntry = Schema.Struct({
  appId: Schema.Int,
  name: Schema.String,
  playtimeMinutes: Schema.Int,
  protonTier: ProtonTier,
  coverUrl: Schema.String,
  cloud: CloudStatus,
  lastPlayedAt: Schema.NullOr(Schema.String),
  notRunnable: Schema.optional(Schema.String),
  hidden: Schema.optional(Schema.Boolean),
});
export type LibraryEntry = typeof LibraryEntry.Type;

/** `appIds` — игры, которые игрок положил в коллекцию сам. */
export const SteamCollection = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  appIds: Schema.Array(Schema.Int),
});
export type SteamCollection = typeof SteamCollection.Type;

/** Привязка Epic в библиотеке; `syncing` — синхронизация идёт сейчас. */
export const EpicLibraryState = Schema.Struct({
  state: EpicAccountState,
  syncing: Schema.Boolean,
});
export type EpicLibraryState = typeof EpicLibraryState.Type;

/**
 * `Private` — профиль Steam скрывает «Сведения об играх»; `entries` — только свои игры.
 * `Ready.entries` — Steam-игры (по убыванию времени в игре, затем по имени), за ними
 * открытые свои (по имени); `syncedAt` — ISO 8601, null — синхронизации не было.
 * `steamProfile` — у пользователя привязан Steam (иначе библиотека только из своих игр).
 * `epic` нет — EGS выключен или не привязан. `collections` — коллекции Steam с играми из
 * `entries`; нет — клиент Steam у нас ещё не запускали.
 */
export const LibraryView = Schema.Union([
  Schema.TaggedStruct("Private", {
    entries: Schema.Array(LibraryEntry),
    epic: Schema.optional(EpicLibraryState),
  }),
  Schema.TaggedStruct("Ready", {
    entries: Schema.Array(LibraryEntry),
    syncedAt: Schema.NullOr(Schema.String),
    steamProfile: Schema.Boolean,
    epic: Schema.optional(EpicLibraryState),
    collections: Schema.optional(Schema.Array(SteamCollection)),
  }),
]);
export type LibraryView = typeof LibraryView.Type;

/** Блок «Недавние»: `lastPlayedAt` — ISO 8601 начала последней сессии. */
export const RecentEntry = Schema.Struct({
  appId: Schema.Int,
  name: Schema.String,
  coverUrl: Schema.String,
  cloud: CloudStatus,
  lastPlayedAt: Schema.String,
  lastDurationMinutes: Schema.Int,
});
export type RecentEntry = typeof RecentEntry.Type;

/** Цена в магазине Steam для России; `fullText` — до скидки. */
export const StorePrice = Schema.Union([
  Schema.TaggedStruct("Free", {}),
  Schema.TaggedStruct("Paid", {
    text: Schema.String,
    fullText: Schema.NullOr(Schema.String),
    discountPercent: Schema.Int,
  }),
]);
export type StorePrice = typeof StorePrice.Type;

/**
 * Карточка магазина Steam. Адреса картинок отсюда, а не по appId: у новых игр в пути есть хеш.
 * `price: null` — купить нельзя (не вышла, продажи закрыты). `clip` — ролик на несколько секунд.
 */
export const StoreInfo = Schema.Struct({
  capsuleUrl: Schema.NullOr(Schema.String),
  headerUrl: Schema.NullOr(Schema.String),
  heroUrl: Schema.NullOr(Schema.String),
  shortDescription: Schema.String,
  price: Schema.NullOr(StorePrice),
  reviewPercent: Schema.NullOr(Schema.Int),
  clip: Schema.NullOr(
    Schema.Struct({ webm: Schema.String, mp4: Schema.String }),
  ),
});
export type StoreInfo = typeof StoreInfo.Type;

/** Почему игра скорее всего не заработает; запуску не мешает. */
export const LaunchRisk = Schema.Union([
  Schema.TaggedStruct("AntiCheat", { names: Schema.Array(Schema.String) }),
  Schema.TaggedStruct("Borked", {}),
]);
export type LaunchRisk = typeof LaunchRisk.Type;

/**
 * Подпись карточки. `Crate` — разные игроки GameCrate за период и сессии прямо сейчас;
 * `Peak` — пик онлайна Steam за сутки; `Weeks` — недель подряд в топе продаж; `Released` —
 * дата выхода, ISO 8601.
 */
export const TrendingStat = Schema.Union([
  Schema.TaggedStruct("Crate", {
    playing: Schema.Int,
    players: Schema.Int,
    period: Schema.Literals(["week", "month"]),
  }),
  Schema.TaggedStruct("Peak", { online: Schema.Int }),
  Schema.TaggedStruct("Weeks", { weeks: Schema.Int }),
  Schema.TaggedStruct("Released", { at: Schema.String }),
]);
export type TrendingStat = typeof TrendingStat.Type;

/**
 * `movement` — на сколько мест игра поднялась за неделю (минус — опустилась), `null` —
 * новичок списка; поля нет — сравнивать не с чем. `store: null` — в Steam России не продаётся,
 * не из Steam или Steam ещё не ответил.
 */
export const TrendingEntry = Schema.Struct({
  appId: Schema.Int,
  name: Schema.String,
  coverUrl: Schema.String,
  cloud: CloudStatus,
  inLibrary: Schema.Boolean,
  store: Schema.NullOr(StoreInfo),
  stat: Schema.NullOr(TrendingStat),
  movement: Schema.optional(Schema.NullOr(Schema.Int)),
  risk: Schema.optional(LaunchRisk),
});
export type TrendingEntry = typeof TrendingEntry.Type;

/** Места — порядок в списке. Списки Steam пусты, пока Steam ни разу не ответил. */
export const TrendingView = Schema.Struct({
  crate: Schema.Array(TrendingEntry),
  topSellers: Schema.Array(TrendingEntry),
  mostPlayed: Schema.Array(TrendingEntry),
  newReleases: Schema.Array(TrendingEntry),
});
export type TrendingView = typeof TrendingView.Type;

/** Описание и медиа из Steam Store (кэш `game_details`). */
export const GameDetails = Schema.Struct({
  shortDescription: Schema.String,
  aboutTheGame: Schema.String,
  developers: Schema.Array(Schema.String),
  publishers: Schema.Array(Schema.String),
  genres: Schema.Array(Schema.String),
  releaseDate: Schema.NullOr(Schema.String),
  metacriticScore: Schema.NullOr(Schema.Int),
  metacriticUrl: Schema.NullOr(Schema.String),
  controllerSupport: Schema.NullOr(Schema.Literals(["full", "partial"])),
  linux: Schema.Boolean,
  achievementsTotal: Schema.Int,
  screenshots: Schema.Array(
    Schema.Struct({ thumb: Schema.String, full: Schema.String }),
  ),
  movies: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      thumbnail: Schema.String,
      hls: Schema.String,
      highlight: Schema.Boolean,
    }),
  ),
});
export type GameDetails = typeof GameDetails.Type;

/**
 * `None` — достижений нет или Steam не ответил; `Private` — профиль Steam закрыт;
 * `Unlinked` — у пользователя нет Steam; `Ready.unlocked` — по дате получения, новые первыми.
 */
export const GameAchievements = Schema.Union([
  Schema.TaggedStruct("None", {}),
  Schema.TaggedStruct("Private", {}),
  Schema.TaggedStruct("Unlinked", {}),
  Schema.TaggedStruct("Ready", {
    total: Schema.Int,
    unlocked: Schema.Array(
      Schema.Struct({
        apiName: Schema.String,
        name: Schema.String,
        description: Schema.String,
        icon: Schema.String,
        unlockedAt: Schema.String,
      }),
    ),
    locked: Schema.Array(
      Schema.Struct({
        apiName: Schema.String,
        name: Schema.String,
        description: Schema.String,
        iconGray: Schema.String,
        hidden: Schema.Boolean,
      }),
    ),
  }),
]);
export type GameAchievements = typeof GameAchievements.Type;

/** `startedAt` — ISO 8601. */
export const GameSessionEntry = Schema.Struct({
  id: Schema.String,
  startedAt: Schema.String,
  minutes: Schema.Int,
});
export type GameSessionEntry = typeof GameSessionEntry.Type;

/**
 * Игра EGS на странице игры: `null` — нет данных в каталоге; `heroUrl` — широкая обложка
 * (запасная — `coverUrl`); `notRunnable` — как в `LibraryEntry`.
 */
export const EgsGameInfo = Schema.Struct({
  appName: Schema.String,
  developer: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  heroUrl: Schema.NullOr(Schema.String),
  notRunnable: Schema.NullOr(Schema.String),
});
export type EgsGameInfo = typeof EgsGameInfo.Type;

/**
 * Страница `/app/game/<appId>`. `details: null` — Steam Store не ответил и кэша нет.
 * `inLibrary: false` — игры нет в библиотеке пользователя (открыта из «В тренде»).
 * `store` — свежая цена и картинки; есть только у игр «В тренде».
 * `own`/`egs` — своя игра или EGS, показываются вместо Steam-блоков.
 */
export const GameView = Schema.Struct({
  appId: Schema.Int,
  name: Schema.String,
  coverUrl: Schema.String,
  cloud: CloudStatus,
  protonTier: ProtonTier,
  inLibrary: Schema.Boolean,
  playtimeMinutes: Schema.Int,
  sizeBytes: Schema.NullOr(Schema.Int),
  lastSession: Schema.NullOr(GameSessionEntry),
  sessions: Schema.Array(GameSessionEntry),
  details: Schema.NullOr(GameDetails),
  achievements: GameAchievements,
  /** Есть ли сейчас подходящий игре воркер для пользователя. */
  available: Schema.Boolean,
  own: Schema.NullOr(OwnGameInfo),
  egs: Schema.optional(EgsGameInfo),
  risk: Schema.optional(LaunchRisk),
  store: Schema.optional(StoreInfo),
});
export type GameView = typeof GameView.Type;

/** Игры с таким `appId` нет ни в каталоге `games`, ни в библиотеке пользователя. */
export class GameNotFound extends Schema.TaggedError<GameNotFound>()(
  "GameNotFound",
  { appId: Schema.Int },
) {}

/**
 * `library.list` синхронизируется со Steam при первом обращении; `library.refresh` при
 * `SteamUnavailable` сохранённую библиотеку не меняет.
 */
export const LibraryRpcs = RpcGroup.make(
  Rpc.make("library.list", { success: LibraryView }),
  Rpc.make("library.refresh", {
    success: LibraryView,
    error: SteamUnavailable,
  }),
  Rpc.make("library.recent", { success: Schema.Array(RecentEntry) }),
  Rpc.make("library.trending", { success: TrendingView }),
  Rpc.make("library.game", {
    payload: Schema.Struct({ appId: Schema.Int }),
    success: GameView,
    error: GameNotFound,
  }),
).middleware(AuthMiddleware);
