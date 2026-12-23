// Хранятся в аккаунте (`user_stream_settings`), а не в браузере: следующая сессия на любом
// устройстве открывается с ними.
import { Effect, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";
import { streamResolutions } from "./literals";

/** «Авто» — Selkies сам подстраивает битрейт под сеть; «ручной» — фиксированный потолок. */
export const StreamQuality = Schema.Literals(["auto", "manual"]);
export type StreamQuality = typeof StreamQuality.Type;

/** «По окну» нет намеренно: смена разрешения на лету роняет Unity-игры. */
export const StreamResolution = Schema.Literals(streamResolutions);
export type StreamResolution = typeof StreamResolution.Type;

export const DebugMode = Schema.Literals(["off", "short", "detailed"]);
export type DebugMode = typeof DebugMode.Type;

/** Мбит/с, целые; `autoBitrateMbps` — потолок режима «Авто». */
export const minBitrateMbps = 2;
export const maxBitrateMbps = 40;
export const autoBitrateMbps = 20;

/**
 * - `bitrateMbps` — потолок ручного режима; при плохой сети Selkies всё равно снизит.
 * - `resolution` — со следующего запуска: идущая сессия разрешение не меняет.
 * - `localLayout` — клавиши символами раскладки игрока (чаты на русском); по умолчанию —
 *   по физическому месту, игры ждут WASD на любой раскладке.
 * - `browserCursor` — курсор игры в полном экране рисует браузер, а не видео.
 * - `windowMouseCapture` — не в полном экране клик по игре захватывает мышь, пока игра прячет курсор.
 * - `browserCursor`/`windowMouseCapture`/`menuTourSeen`/`fullscreenTutorialSeen` необязательны на
 *   входе: вкладки со старым сайтом сохраняют без них, и `save` не должен им отказывать.
 */
export const StreamSettings = Schema.Struct({
  quality: StreamQuality,
  bitrateMbps: Schema.Int.check(
    Schema.isBetween({ minimum: minBitrateMbps, maximum: maxBitrateMbps }),
  ),
  resolution: StreamResolution,
  debug: DebugMode,
  menuTourSeen: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
  localLayout: Schema.Boolean,
  fullscreenTutorialSeen: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
  browserCursor: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
  windowMouseCapture: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true)),
  ),
});
export type StreamSettings = typeof StreamSettings.Type;

export const defaultStreamSettings: StreamSettings = {
  quality: "auto",
  bitrateMbps: autoBitrateMbps,
  resolution: "1080p",
  debug: "off",
  menuTourSeen: false,
  localLayout: false,
  fullscreenTutorialSeen: false,
  browserCursor: true,
  windowMouseCapture: true,
};

const decodeField = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown,
  fallback: S["Type"],
): S["Type"] => {
  const decoded = Schema.decodeUnknownOption(schema)(value);
  return decoded._tag === "Some" ? decoded.value : fallback;
};

/**
 * Поле за полем: битое поле откатывается к своему умолчанию, а не вся запись (так
 * сохранённое `resolution: "window"` становится `"1080p"`).
 */
export const decodeStreamSettings = (value: unknown): StreamSettings => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return defaultStreamSettings;
  const record = value as Record<string, unknown>;
  return {
    quality: decodeField(
      StreamQuality,
      record["quality"],
      defaultStreamSettings.quality,
    ),
    bitrateMbps: decodeField(
      StreamSettings.fields.bitrateMbps,
      record["bitrateMbps"],
      defaultStreamSettings.bitrateMbps,
    ),
    resolution: decodeField(
      StreamResolution,
      record["resolution"],
      defaultStreamSettings.resolution,
    ),
    debug: decodeField(DebugMode, record["debug"], defaultStreamSettings.debug),
    menuTourSeen: decodeField(
      Schema.Boolean,
      record["menuTourSeen"],
      defaultStreamSettings.menuTourSeen,
    ),
    localLayout: decodeField(
      Schema.Boolean,
      record["localLayout"],
      defaultStreamSettings.localLayout,
    ),
    fullscreenTutorialSeen: decodeField(
      Schema.Boolean,
      record["fullscreenTutorialSeen"],
      defaultStreamSettings.fullscreenTutorialSeen,
    ),
    browserCursor: decodeField(
      Schema.Boolean,
      record["browserCursor"],
      defaultStreamSettings.browserCursor,
    ),
    windowMouseCapture: decodeField(
      Schema.Boolean,
      record["windowMouseCapture"],
      defaultStreamSettings.windowMouseCapture,
    ),
  };
};

export type DisplaySize = { readonly width: number; readonly height: number };

/** Единственные допустимые размеры экрана. */
export const streamDisplaySizes: Record<StreamResolution, DisplaySize> = {
  "720p": { width: 1280, height: 720 },
  "1080p": { width: 1920, height: 1080 },
  "1440p": { width: 2560, height: 1440 },
};

export const defaultDisplaySize: DisplaySize = streamDisplaySizes["1080p"];

/** При качестве «Авто» разрешение не выбирается — экран по умолчанию. */
export const displaySizeOf = (settings: StreamSettings): DisplaySize =>
  settings.quality === "auto"
    ? defaultDisplaySize
    : streamDisplaySizes[settings.resolution];

const resolutionRank: Record<StreamResolution, number> = {
  "720p": 0,
  "1080p": 1,
  "1440p": 2,
};

export const capResolution = (
  wanted: StreamResolution,
  max: StreamResolution,
): StreamResolution =>
  resolutionRank[wanted] <= resolutionRank[max] ? wanted : max;

/** Белый список, общий для агента и оркестратора. */
export const allowedDisplaySize = (value: unknown): DisplaySize => {
  if (
    typeof value !== "object" ||
    value === null ||
    !("width" in value) ||
    !("height" in value)
  )
    return defaultDisplaySize;
  const { width, height } = value as { width: unknown; height: unknown };
  const match = Object.values(streamDisplaySizes).find(
    (size) => size.width === width && size.height === height,
  );
  return match ?? defaultDisplaySize;
};

/** `streamSettings.get` без записи или с битой записью отдаёт умолчания. */
export const StreamSettingsRpcs = RpcGroup.make(
  Rpc.make("streamSettings.get", { success: StreamSettings }),
  Rpc.make("streamSettings.save", {
    payload: StreamSettings,
    success: StreamSettings,
  }),
).middleware(AuthMiddleware);
