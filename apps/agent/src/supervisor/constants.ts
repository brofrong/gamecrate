// Константы надзора за сессиями: контракт образа, таймауты, причины отказов, метки.
import { containerGoneReason, defaultSessionSettings } from "@cg/rpc";
import { Duration } from "effect";

/**
 * Файл, куда обёртка образа `cg-game-exit` пишет, чем кончился процесс игры
 * (спека 2026-10-29 §4.2).
 */
export const GAME_EXIT_FILE = "/tmp/cg-game-exit";

/** Журнал облака Steam в доме пользователя (контракт образа). */
export const CLOUD_LOG = "/home/ubuntu/.local/share/Steam/logs/cloud_log.txt";
/** Строка журнала облака: выгрузка сохранений завершилась. */
export const CLOUD_MARKER = "Upload complete, result OK";
/**
 * Строка entrypoint'а базового образа: композитор Wayland не видит GPU
 * (нет `nvidia-drm modeset=1`) — захват пойдёт программно, сессия бесполезна.
 */
export const GPU_FAILURE_LINE = "GPU: the compositor cannot reach it";
/** Порт веб-интерфейса Selkies в контейнере (наружу не публикуется). */
export const SELKIES_PORT = 8080;

export const READY_TIMEOUT = Duration.minutes(2);
export const READY_POLL = Duration.seconds(2);
export const GAME_POLL = Duration.seconds(5);
export const CLOUD_TIMEOUT = Duration.seconds(60);
export const CLOUD_POLL = Duration.seconds(2);
export const STAGE_POLL = Duration.seconds(2);
/**
 * Остановка своей игры или EGS-игры: ждём, пока уйдёт обёртка `cg-game-exit`
 * (своя игра — после SIGTERM, она дописывает конфиг и сохранения сама, SoH
 * пишет их по SIGTERM; EGS-игра — после `cg-egs-close`, то есть `wineserver
 * -k`, без гарантии сохранения), опрос раз в `GAME_EXIT_POLL`; дольше
 * `GAME_EXIT_TIMEOUT` — предупреждение, и профиль снимается как есть.
 */
export const GAME_EXIT_TIMEOUT = Duration.seconds(15);
export const GAME_EXIT_POLL = Duration.millis(500);
/**
 * Этап не меняется дольше этого — опрос реже (`STAGE_SLOW_POLL`): окно игры не
 * находится (лаунчер, нераспознанная игра), а скрипт на каждый вызов обходит процессы
 * и окна. Сайт к этому времени уже подсказывает «Показать экран».
 */
export const STAGE_SLOW_AFTER = Duration.minutes(3);
export const STAGE_SLOW_POLL = Duration.seconds(10);
/** Сколько ждать `cg-session-stage`: зависший X11 не должен останавливать опрос. */
export const STAGE_CHECK_TIMEOUT = Duration.seconds(10);
/** Опрос журнала подключения Steam в сессии с посевом (`watchSeededLogin`). */
export const LOGIN_LOG_POLL = Duration.seconds(2);
/**
 * Журнал подключения так и не пошёл (клиент не дошёл до подключения — это не
 * отказ во входе) — наблюдение за посевом молча кончается.
 */
export const LOGIN_LOG_TIMEOUT = Duration.minutes(10);
/**
 * Ожидание ответа Steam на попытку входа с посевом: в `StartSession` своего
 * поля нет — дефолт `steamLoginTimeoutSeconds` установщика.
 */
export const SEEDED_LOGIN_TIMEOUT = Duration.seconds(
  defaultSessionSettings.steamLoginTimeoutSeconds,
);
export const HEARTBEAT_INTERVAL = Duration.seconds(30);
/**
 * Повтор последней известной таблицы токенов Selkies защищённой сессии
 * (задача 5): лечит её перезапуск/временный сбой без отдельной команды
 * оркестратора — стенд задачи 1 подтвердил, что повтор той же таблицы
 * несколько раз никого не тревожит.
 */
export const ACCESS_REPOST_INTERVAL = Duration.seconds(30);
export const STOP_TIMEOUT_SEC = 15;
/** Пауза между попытками убрать контейнер, чья остановка не удалась. */
export const CLEANUP_RETRY = Duration.seconds(30);
/**
 * Сколько повторять уборку каждые `CLEANUP_RETRY` (процессы в D-состоянии внутри
 * `sync()` висели 15–35 мин); дальше — `session-container-stuck` в лог (решает
 * человек), попытки реже — каждые `CLEANUP_STUCK_RETRY`, слот всё так же занят.
 */
export const CLEANUP_GIVE_UP = Duration.minutes(60);
/** Пауза между попытками уборки после `CLEANUP_GIVE_UP`. */
export const CLEANUP_STUCK_RETRY = Duration.minutes(5);
/**
 * Метка в `<SCRATCH_DIR>/<id>`: профиль сессии уже сохранён — контейнер можно
 * удалить со слоями (в том числе после перезапуска агента). Уходит вместе со scratch.
 */
export const PROFILE_SAVED_MARKER = "profile-saved";
export const SHM_SIZE_BYTES = 2 * 1024 * 1024 * 1024;

/** Причины `Failed` (их видит пользователь). */
export const failReasons = {
  dockerStart: "Не удалось запустить игровой сервер",
  streamTimeout: "Стрим не запустился за 2 минуты",
  gpuCapture: "На сервере не работает захват экрана GPU",
  containerGone: containerGoneReason,
  invalidCommand: "Некорректная команда запуска сессии",
  profileRestore: "Не удалось загрузить профиль пользователя",
  profileTooLarge: "Профиль пользователя слишком большой (больше 1 ГиБ)",
  noSpace: "На сервере закончилось место",
  ownGameMissing: "Игры нет на этом сервере",
  egsUnsupported: "Образ сервера не поддерживает EGS-игры",
  streamAccess: "Не удалось включить защищённый стрим",
} as const;

/**
 * Причины `StreamAccessFailed` (задача 5): фиксированные строки без каких-либо
 * данных из команды/сети — секреты (токены, главный ключ) попасть в них не
 * могут по построению, а не потому, что где-то вырезаны.
 */
export const streamAccessUnknownReason =
  "Сессия не найдена или её стрим не защищён";
export const streamAccessApplyFailedReason =
  "Не удалось обновить таблицу токенов Selkies";

/**
 * Метки контейнера сессии с пользователем и базовой версией профиля (пусто —
 * профиля не было): по ним подхваченная после перезапуска агента сессия
 * сохраняет профиль так же, как начатая этим агентом.
 */
export const USER_LABEL = "cg.user";
export const BASE_VERSION_LABEL = "cg.base-version";
/**
 * Метка контейнера EGS-игры (план «Epic Games Store»): код приложения EGS
 * (`egs.appName`), по ней подхваченная после перезапуска агента сессия знает,
 * что это EGS-игра, а не Steam.
 */
export const EGS_GAME_LABEL = "cg.egs";
