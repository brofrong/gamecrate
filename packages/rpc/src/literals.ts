// Списки строк, общие для контракта (`Schema.Literals` здесь, в @cg/rpc) и
// колонок схемы БД (`text(…, { enum })` в @cg/db). Модуль ничего не
// импортирует: drizzle-kit грузит файлы схемы под node без резолва TS-пакетов
// монорепы, и через подпуть `@cg/rpc/literals` ему доступен только такой файл.

/** Состояния сессии (`SessionState`, колонка `sessions.state`). */
export const sessionStates = [
  "queued",
  "installing",
  "starting",
  "playing",
  "idle_warning",
  "disconnected",
  "stopping",
  "ended",
  "failed",
] as const;

/** Этапы запуска до появления окна игры (`SessionStage`, `sessions.stage`). */
export const sessionStages = [
  "computer",
  "steam",
  "login",
  "prepare",
  "loading",
  "visible",
] as const;

/** Этапы задачи установки (`InstallStage`, `install_jobs.stage`). */
export const installStages = [
  "preparing",
  "login",
  "library",
  "components",
  "downloading",
  "moving",
  "space",
  "publishing",
] as const;

/** Куда ставит задача установки (`install_jobs.library`); `null` — локально на сервер. */
export const installLibraries = ["shared"] as const;

/** Состояния задачи установки (`AdminInstall.state`, `install_jobs.state`). */
export const installJobStates = [
  "queued",
  "running",
  "done",
  "failed",
] as const;

/** Состояния облачного сервера (`CloudServerState`, `cloud_servers.state`). */
export const cloudServerStates = [
  "requested",
  "creating",
  "booting",
  "ready",
  "draining",
  "deleting",
  "deleted",
  "failed",
] as const;

/** Чем закончилась игра (`GameEnd`, `session_metrics.game_end`). */
export const gameEnds = [
  "quit",
  "crash",
  "error",
  "stopped",
  "unknown",
] as const;

/** Состояния попытки привязки Epic (`EpicLoginStatus`, `epic_logins.state`). */
export const epicLoginStates = [
  "pending",
  "waiting",
  "done",
  "expired",
  "failed",
  "cancelled",
] as const;

/** Состояния привязанного аккаунта Epic (`EpicAccountState`, `epic_accounts.state`). */
export const epicAccountStates = ["ok", "relink"] as const;

/** Источник строки лога (`LogSource`, `logs.source`). */
export const logSources = [
  "agent",
  "steam",
  "container",
  "boot",
  "orchestrator",
] as const;

/** Уровни лога (`LogLevelName`, `logs.level`). */
export const logLevels = ["Info", "Warn", "Error", "Fatal"] as const;

/** Роли пользователя (`Role`, `user.role`). */
export const roles = ["player", "admin"] as const;

/** Разрешения стрима (`StreamResolution`, `tariffs.max_resolution`). */
export const streamResolutions = ["720p", "1080p", "1440p"] as const;

/** Состояния версии пакета игры «Из ящика» (`own_game_versions.state`). */
export const ownVersionStates = ["uploading", "ready", "failed"] as const;

/** Состояния копии пакета на месте (`own_game_copies.state`). */
export const ownCopyStates = [
  "placing",
  "ready",
  "failed",
  "removing",
] as const;

/** Форматы архива пакета (`own_game_versions.format`). */
export const ownArchiveFormats = ["tar.gz", "tar.zst", "zip"] as const;

/** Опрос после сессии или баг-репорт из шапки. */
export const feedbackKinds = ["survey", "bug"] as const;

export const feedbackImageSlots = ["problems", "other", "bug"] as const;

/** Разделы ачивок в порядке показа (`AchievementSection`). */
export const achievementSections = [
  "first",
  "hours",
  "clock",
  "holidays",
  "games",
  "steam",
  "friends",
  "tech",
  "together",
  "secrets",
  "meta",
] as const;

export const achievementRarities = [
  "common",
  "rare",
  "epic",
  "legendary",
] as const;

/** Отметки, которые иначе потерялись бы (`achievement_facts.kind`). */
export const achievementFactKinds = [
  "steam-unlock",
  "steam-almost",
  "steam-complete",
  "untouched",
  "dormant",
  "trending",
  "guest-minute",
  "guests-together",
  "play-device",
  "played-with",
  "play-zone",
  "done",
  "wanted",
  "rare-unlock",
  "horror",
] as const;

/** С чего играют (факт `played-with`); геймпад — отдельная отметка, он бывает у любого устройства. */
export const playedWith = ["phone", "app", "browser", "gamepad"] as const;

/** Что игрок сделал на сайте сам (факт `done`); об остальных `done` знает только сервер. */
export const siteEvents = [
  "konami",
  "knock",
  "lost",
  "month-card",
  "tour",
] as const;

/** id всех ачивок в порядке показа. Не переименовывать: по ним записано полученное игроками. */
export const achievementIds = [
  "first-launch",
  "unboxing",
  "steam-link",
  "epic-link",
  "both-stores",
  "tuner",
  "librarian",
  "sofa",
  "desktop-app",
  "settler",
  "h10",
  "h50",
  "h100",
  "h250",
  "h500",
  "h1000",
  "marathon",
  "snack",
  "one-more-turn",
  "monogamy",
  "second-job",
  "flight",
  "transsib",
  "to-the-last-drop",
  "night-shift",
  "early-bird",
  "sunrise",
  "lunch",
  "cinderella",
  "leet",
  "friday",
  "monday",
  "weekend",
  "seven-days",
  "busy-month",
  "anniversary",
  "friday-13",
  "leap-day",
  "four-seasons",
  "chimes",
  "olivier",
  "holidays",
  "true-love",
  "socks",
  "tulip",
  "april-fool",
  "gagarin",
  "may-4",
  "inner-child",
  "solstice",
  "gamer-day",
  "september-1",
  "day-256",
  "pumpkin",
  "snowman",
  "taster",
  "collector",
  "omnivore",
  "museum",
  "shelf-of-shame",
  "bulldozer",
  "old-guard",
  "fresh",
  "palette",
  "pedal",
  "d20",
  "indie",
  "simulator",
  "armchair-sport",
  "top-score",
  "bad-taste",
  "fan",
  "carousel",
  "old-friend",
  "trendy",
  "pioneer",
  "got-one",
  "magpie",
  "chest",
  "combo",
  "almost",
  "platinum",
  "bat",
  "rare-gem",
  "open-door",
  "not-alone",
  "full-sofa",
  "stadium",
  "spare-keyboard",
  "take-the-wheel",
  "split-screen",
  "four-hands",
  "party-soul",
  "sleepover",
  "slippers",
  "partner",
  "word-of-mouth",
  "show-off",
  "bouncer",
  "phoenix",
  "crystal",
  "patience",
  "toaster",
  "mover",
  "grill",
  "phone",
  "portal",
  "three-devices",
  "bug-jar",
  "critic",
  "guestbook",
  "season-ticket",
  "regular",
  "patron",
  "entomologist",
  "cold-feet",
  "oops",
  "asleep",
  "answer-42",
  "fuse",
  "deja-vu",
  "off-and-on",
  "konami",
  "knock",
  "lost",
  "traveller",
  "own-guest",
  "patch-reader",
  "a10",
  "a50",
  "a100",
  "detective",
  "all-holidays",
] as const;
