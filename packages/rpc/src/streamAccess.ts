// Протокол доступа к стриму (спека «Ссылка на сессию»): таблица персональных
// токенов Selkies 2.0.0 (secure mode), которую оркестратор шлёт агенту, и
// общие помощники — какие HTTP-пути Selkies служебные (принимают главный
// ключ), и как маскировать `token=` в логах прокси/агента.
import { Schema } from "effect";

/** Имя способности в `AgentConnect.capabilities`: агент умеет `SetStreamAccess`. */
export const STREAM_ACCESS_CAPABILITY = "stream-access";

/**
 * Роль гостя в терминах Selkies: `controller` держит слот ввода (клавиатура/
 * мышь/геймпад), `viewer` — только видео (стенд, задача 1, п.1–2).
 */
export const StreamAccessRole = Schema.Literals(["controller", "viewer"]);
export type StreamAccessRole = typeof StreamAccessRole.Type;

/** Слот управления Selkies: 1 — владелец, 2–4 — гости (`session_guests_slot_range`). */
const SlotNumber = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 4 }),
);

/**
 * Одна строка таблицы доступа, которую оркестратор шлёт агенту
 * (`SetStreamAccess.tokens`), а агент выдаёт Selkies через `POST
 * /api/tokens` (главный ключ). `token` — персональный токен Selkies этого
 * человека (`Redacted` — ни в лог, ни в отчёт агента попадать не должен,
 * провод несёт исходную строку, как `SteamLoginSeed`). `role`/`slot` —
 * то, что Selkies назначит токену: `slot: null` — без слота управления
 * (зритель или контроллер без места, спека §«Ссылка на сессию»).
 * `mkControl` — этому токену разрешён `mouse_keyboard` (один владелец этого
 * режима на сессию, `session_guests_mk_idx`). `kbControl` — доступ к
 * клавиатуре (`keyboard`); в отличие от `mkControl`, его может держать
 * сразу несколько токенов одновременно (задача 1 «общая клавиатура» —
 * патч Selkies читает `kb_control` из той же таблицы `/api/tokens`); нет
 * поля — старый оркестратор или гость без доступа к клавиатуре.
 */
export const StreamAccessEntry = Schema.Struct({
  token: Schema.RedactedFromValue(Schema.String),
  role: StreamAccessRole,
  slot: Schema.NullOr(SlotNumber),
  mkControl: Schema.Boolean,
  kbControl: Schema.optional(Schema.Boolean),
});
export type StreamAccessEntry = typeof StreamAccessEntry.Type;

/**
 * Путь Selkies в каноническом виде для сравнения: декодирован, повторные
 * слэши схлопнуты, сегменты `.` и `..` разрешены уже после декодирования
 * (`/api/x/%2E%2E/tokens` → `/api/tokens`; `..` выше корня остаётся в
 * корне), нижний регистр, без завершающего слэша. Только путь — без query и
 * фрагмента. Не декодируется — `null` (вызывающий решает отказом).
 */
export const normalizeSelkiesPath = (rawPath: string): string | null => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  const segments: Array<string> = [];
  for (const segment of decoded.toLowerCase().split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`;
};

/**
 * Служебные HTTP-пути Selkies, принимающие главный ключ (`SELKIES_MASTER_TOKEN`)
 * вместо личного токена — прокси должен пускать их только с агента/
 * оркестратора, не с чужого запроса гостя. Все найдены на стенде (задача 1,
 * `is_control_path`, `stream_server.py:1855–1862`):
 * - `/api/tokens` — выдача/замена таблицы токенов (`SetStreamAccess`);
 * - `/api/switch` — переключение раскладки/дисплея сессии (`handle_switch`);
 * - `/api/recording` — старт/стоп записи экрана;
 * - `/api/sessions/<id>` — удаление чужой сессии Selkies (`session_delete`).
 *
 * `/api/sessions` сам по себе (без `/<id>`) — публичный список без ключа
 * (`webrtc_engine.py:874–893`) и в этот список не входит.
 */
const path = (normalized: string, prefix: string): boolean =>
  normalized === prefix || normalized.startsWith(`${prefix}/`);

export const isSelkiesAdminPath = (rawPath: string): boolean => {
  const normalized = normalizeSelkiesPath(rawPath);
  // Не декодируется — не можем понять путь, считаем его служебным
  // (безопасный отказ — прокси его не пропустит гостю).
  if (normalized === null) return true;

  if (path(normalized, "/api/tokens")) return true;
  if (path(normalized, "/api/switch")) return true;
  if (path(normalized, "/api/recording")) return true;
  // Только /api/sessions/<что-то>; голый /api/sessions (или с одним хвостовым
  // слэшем, уже убранным выше) — не админский.
  if (normalized.startsWith("/api/sessions/")) return true;

  return false;
};

/**
 * Маскирует значение `token=` в строке лога (запрос прокси/агента) — до
 * первого `&`, `#`, пробела или кавычки. Строки без `token=` не меняет.
 */
export const maskStreamToken = (text: string): string =>
  text.replace(/token=[^&#\s'"]*/g, "token=***");
