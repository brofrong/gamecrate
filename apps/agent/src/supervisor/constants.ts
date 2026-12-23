import {
  containerGoneReason,
  defaultSessionSettings,
  STREAM_POINT_SECONDS,
} from "@cg/rpc";
import { Duration } from "effect";

/** Файл, куда обёртка образа `cg-game-exit` пишет, чем кончился процесс игры. */
export const GAME_EXIT_FILE = "/tmp/cg-game-exit";

/** Журнал облака Steam в доме пользователя (контракт образа). */
export const CLOUD_LOG = "/home/ubuntu/.local/share/Steam/logs/cloud_log.txt";
/** Конец выгрузки в журнале облака; вторая строка — выгружать было нечего. */
export const CLOUD_DONE = [
  "Upload complete, result OK",
  "Upload complete in build list",
];
/**
 * Строка entrypoint'а базового образа: композитор Wayland не видит GPU
 * (нет `nvidia-drm modeset=1`) — захват пойдёт программно, сессия бесполезна.
 */
export const GPU_FAILURE_LINE = "GPU: the compositor cannot reach it";
/** Итог фоновой пробы, если агент передал `CG_GPU_FACTS` (`selkies-gpu-probe` образа). */
export const GPU_VERIFIED_LINE = "GPU: facts verified";
export const GPU_CHANGED_LINE = "GPU: facts changed";
/** Сюда проба образа кладёт годный ответ, если агент его не передал. */
export const GPU_FACTS_FILE = "/tmp/cg-gpu-facts";
export const GPU_FACTS_POLL = Duration.millis(200);
/** Проба идёт 2 с, и до её конца стол не поднимается: ожидание никого не задерживает. */
export const GPU_FACTS_TIMEOUT = Duration.seconds(6);
/** Порт веб-интерфейса Selkies в контейнере (наружу не публикуется). */
export const SELKIES_PORT = 8080;

export const READY_TIMEOUT = Duration.minutes(2);
export const READY_POLL = Duration.millis(500);
export const GAME_POLL = Duration.seconds(5);
export const CLOUD_TIMEOUT = Duration.seconds(60);
/** Steam начинает выгрузку через секунду после выхода игры. Не начал — уже не начнёт. */
export const CLOUD_START_TIMEOUT = Duration.seconds(15);
export const CLOUD_POLL = Duration.seconds(2);
export const STAGE_POLL = Duration.seconds(1);
/**
 * Ожидание ухода обёртки `cg-game-exit` при остановке своей игры (после SIGTERM она
 * дописывает конфиг и сохранения сама: SoH пишет их по SIGTERM) или EGS-игры (после
 * `cg-egs-close`, то есть `wineserver -k`, без гарантии сохранения). Дольше — профиль
 * снимается как есть.
 */
export const GAME_EXIT_TIMEOUT = Duration.seconds(15);
export const GAME_EXIT_POLL = Duration.millis(500);
/**
 * Этап не меняется дольше этого — опрос реже: окно игры не находится (лаунчер,
 * нераспознанная игра), а скрипт на каждый вызов обходит процессы и окна. Сайт к
 * этому времени уже подсказывает «Показать экран».
 */
export const STAGE_SLOW_AFTER = Duration.minutes(3);
export const STAGE_SLOW_POLL = Duration.seconds(10);
/** Сколько ждать `cg-session-stage`: зависший X11 не должен останавливать опрос. */
export const STAGE_CHECK_TIMEOUT = Duration.seconds(10);
/** Сколько ждать `cg-session-windows`: игрок в это время смотрит на открытое меню. */
export const WINDOWS_TIMEOUT = Duration.seconds(5);
/** Замер короче периода: остаток — на запуск `docker exec`. */
export const GAME_FPS_PERIOD = Duration.seconds(STREAM_POINT_SECONDS);
export const GAME_FPS_SECONDS = STREAM_POINT_SECONDS - 1;
export const GAME_FPS_TIMEOUT = Duration.seconds(GAME_FPS_SECONDS + 6);
export const LOGIN_LOG_POLL = Duration.seconds(2);
/**
 * Журнал подключения так и не пошёл — клиент не дошёл до подключения, это не отказ
 * во входе: наблюдение за посевом молча кончается.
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
 * Повтор последней таблицы токенов Selkies лечит его перезапуск или сбой без команды
 * оркестратора; повтор той же таблицы безвреден (проверено на стенде).
 */
export const ACCESS_REPOST_INTERVAL = Duration.seconds(30);
export const STOP_TIMEOUT_SEC = 15;
/** Пауза между попытками убрать контейнер, чья остановка не удалась. */
export const CLEANUP_RETRY = Duration.seconds(30);
/**
 * Процессы в D-состоянии внутри `sync()` висели 15–35 мин. Дальше —
 * `session-container-stuck` в лог (решает человек), попытки реже, слот всё так же занят.
 */
export const CLEANUP_GIVE_UP = Duration.minutes(60);
export const CLEANUP_STUCK_RETRY = Duration.minutes(5);
/**
 * Файл в `<SCRATCH_DIR>/<id>`: профиль уже сохранён, контейнер можно удалить со слоями
 * (в том числе после перезапуска агента). Уходит вместе со scratch.
 */
export const PROFILE_SAVED_MARKER = "profile-saved";
/**
 * Метка образа: его `cg-launch` ждёт файл из `CG_HOME_GATE`, прежде чем запустить Steam или
 * игру. Без неё контейнер можно стартовать только с уже готовым домом.
 */
export const HOME_GATE_LABEL = "ru.gamecrate.home-gate";
/** Метка агента, который задал `CG_HOME_GATE` и ведёт `HOME_READY_MARKER`. */
export const AGENT_HOME_GATE_LABEL = "cg.home-gate";
export const HOME_GATE_DIR = "/var/lib/cg-home";
export const HOME_GATE_FILE = `${HOME_GATE_DIR}/ready`;
/**
 * Файл в `<SCRATCH_DIR>/<id>`: профиль игрока уже в доме контейнера. Запущенный контейнер
 * с воротами и без этого файла нельзя подхватывать: он сохранил бы пустой дом поверх профиля.
 */
export const HOME_READY_MARKER = "home-ready";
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
 * Причины `StreamAccessFailed` — фиксированные строки без данных из команды и сети:
 * секреты (токены, главный ключ) не попадают в них по построению.
 */
export const streamAccessUnknownReason =
  "Сессия не найдена или её стрим не защищён";
export const streamAccessApplyFailedReason =
  "Не удалось обновить таблицу токенов Selkies";

/**
 * Пользователь и базовая версия профиля (пусто — профиля не было): по ним сессия,
 * подхваченная после перезапуска агента, сохраняет профиль как начатая им.
 */
export const USER_LABEL = "cg.user";
export const BASE_VERSION_LABEL = "cg.base-version";
/** `egs.appName`: по ней подхваченная после перезапуска сессия знает, что игра из EGS. */
export const EGS_GAME_LABEL = "cg.egs";
