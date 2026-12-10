// Доступ к стриму через персональные токены Selkies 2.0.0 (secure mode).
import { Schema } from "effect";

/** Имя способности в `AgentConnect.capabilities`: агент умеет `SetStreamAccess`. */
export const STREAM_ACCESS_CAPABILITY = "stream-access";

/** `controller` держит слот ввода (клавиатура/мышь/геймпад), `viewer` — только видео. */
export const StreamAccessRole = Schema.Literals(["controller", "viewer"]);
export type StreamAccessRole = typeof StreamAccessRole.Type;

/** Слот управления Selkies: 1 — владелец, 2–4 — гости (`session_guests_slot_range`). */
const SlotNumber = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 4 }),
);

/**
 * Агент выдаёт строку Selkies через `POST /api/tokens` (главный ключ). `token` — `Redacted`:
 * не должен попасть в лог и отчёт агента, по проводу идёт исходная строка. `slot: null` —
 * без слота управления (зритель или контроллер без места). `mkControl` (`mouse_keyboard`) —
 * один на сессию (`session_guests_mk_idx`); `kbControl` могут держать несколько токенов
 * сразу (патч Selkies читает `kb_control` из `/api/tokens`); нет поля — старый оркестратор
 * или гость без клавиатуры.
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
 * `.` и `..` разрешаются после декодирования, иначе `/api/x/%2E%2E/tokens` обходит проверку.
 * Принимает только путь, без query и фрагмента. Не декодируется — `null`, вызывающий отказывает.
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
 * Пути Selkies, принимающие главный ключ (`SELKIES_MASTER_TOKEN`): прокси пускает их только
 * от агента/оркестратора, не от гостя. Список — `is_control_path` в `stream_server.py`:
 * `/api/tokens`, `/api/switch`, `/api/recording`, `/api/sessions/<id>` (удаление сессии).
 * Голый `/api/sessions` — публичный список без ключа (`webrtc_engine.py`).
 */
const path = (normalized: string, prefix: string): boolean =>
  normalized === prefix || normalized.startsWith(`${prefix}/`);

export const isSelkiesAdminPath = (rawPath: string): boolean => {
  const normalized = normalizeSelkiesPath(rawPath);
  // Непонятный путь считаем служебным: безопасный отказ.
  if (normalized === null) return true;

  if (path(normalized, "/api/tokens")) return true;
  if (path(normalized, "/api/switch")) return true;
  if (path(normalized, "/api/recording")) return true;
  if (normalized.startsWith("/api/sessions/")) return true;

  return false;
};

/** Маскирует `token=` в строке лога прокси/агента. */
export const maskStreamToken = (text: string): string =>
  text.replace(/token=[^&#\s'"]*/g, "token=***");
