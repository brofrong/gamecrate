// Протокол Selkies 2.3 (сверено с веб-клиентом `web/selkies-web-core`):
// - `settings.video_bitrate` (кбит/с) — единственная нужная настройка. Потолок — меньшее из
//   потолка режима и тарифа; это браузерная граница, серверная — `SELKIES_VIDEO_BITRATE`, которую
//   агент ставит контейнеру (`apps/agent/src/supervisor/specs.ts`). Действуют обе.
// - Без `statsOpen` `window.stream_stats.latest` остаётся `null`.
// - `serverSettings` Selkies шлёт в своё же окно (родителю не пишет), в т.ч. когда сервер подрезал
//   настройки, — слушаем `frame.contentWindow` и переприменяем свои.
// - `getStats` в WebRTC-пути не работает — статистику читаем из глобалов окна iframe.
// - Разрешение не трогаем никогда (решение владельца): смена на лету роняет Unity-игры сменой
//   выходов XRandR, поэтому `setManualResolution`/`resetResolutionToWindow` не отправляются;
//   разрешение задаёт агент при старте контейнера.
import { autoBitrateMbps, type StreamSettings } from "@cg/rpc";

/** О разрешении сообщений нет — см. выше. */
export type SelkiesMessage =
  | { type: "settings"; settings: { video_bitrate: number } }
  | { type: "statsOpen"; open: boolean };

/** Мбит/с; у «авто» — фиксированный потолок контроля заторов. */
const ceilingMbps = (settings: StreamSettings): number =>
  settings.quality === "auto" ? autoBitrateMbps : settings.bitrateMbps;

/** Плана ещё нет — вызывающий подставляет `capMbps` без ограничения (`Player`). */
export function settingsMessages(
  settings: StreamSettings,
  capMbps: number,
): ReadonlyArray<SelkiesMessage> {
  return [
    {
      type: "settings",
      settings: {
        video_bitrate: Math.min(ceilingMbps(settings), capMbps) * 1_000,
      },
    },
  ];
}

export function changedSettingsMessages(
  prev: StreamSettings,
  next: StreamSettings,
  capMbps: number,
): ReadonlyArray<SelkiesMessage> {
  const prevCeiling = Math.min(ceilingMbps(prev), capMbps);
  const nextCeiling = Math.min(ceilingMbps(next), capMbps);
  return prevCeiling === nextCeiling ? [] : settingsMessages(next, capMbps);
}

/** За последнюю секунду; поле не того типа в источнике — `null`. */
export type SelkiesSample = {
  /** Когда Selkies снял выборку, мс его часов: у застывшей не меняется. */
  readonly at: number | null;
  /** Отправил сервер; в потоковом режиме Selkies повторяет кадр, если игра не нарисовала новый. */
  readonly encodedFps: number | null;
  /** Загрузка сервера целиком. */
  readonly gpuPercent: number | null;
  readonly cpuPercent: number | null;
  readonly fps: number | null;
  readonly mbps: number | null;
  readonly rttMs: number | null;
  readonly decodeMs: number | null;
  readonly jitterMs: number | null;
  readonly lossPercent: number | null;
  readonly framesDropped: number | null;
  readonly codec: string | null;
  readonly resolution: string | null;
};

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" ? value : null;

const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/**
 * Только перечисленные поля: в этих объектах лежат токен и имя аккаунта Steam — их не копируем и
 * не логируем. Любая ошибка доступа к окну — `null`.
 */
export function readSelkiesStats(win: Window | null): SelkiesSample | null {
  try {
    if (win === null) return null;
    const globals = win as unknown as {
      stream_stats?: { latest?: unknown };
      stream_client?: unknown;
    };
    const latest = globals.stream_stats?.latest;
    if (latest === null || latest === undefined || typeof latest !== "object")
      return null;
    const latestRecord = latest as Record<string, unknown>;
    const client = globals.stream_client as Record<string, unknown> | undefined;
    return {
      at: numberOrNull(latestRecord["t"]),
      encodedFps: numberOrNull(latestRecord["encoded_fps"]),
      gpuPercent: numberOrNull(latestRecord["gpu_percent"]),
      cpuPercent: numberOrNull(latestRecord["cpu_percent"]),
      fps: numberOrNull(latestRecord["fps"]),
      mbps: numberOrNull(latestRecord["mbps"]),
      rttMs: numberOrNull(latestRecord["rtt_ms"]),
      decodeMs: numberOrNull(latestRecord["decode_ms"]),
      jitterMs: numberOrNull(latestRecord["jitter_buffer_ms"]),
      lossPercent: numberOrNull(latestRecord["packet_loss_percent"]),
      framesDropped: numberOrNull(latestRecord["frames_dropped"]),
      codec: stringOrNull(client?.["codec"]),
      resolution: stringOrNull(client?.["resolution"]),
    };
  } catch {
    return null;
  }
}

export type SelkiesBridge = {
  attach(frame: HTMLIFrameElement): void;
  update(prev: StreamSettings, next: StreamSettings): void;
  /** Значение переживает следующий `attach`. */
  setStatsOpen(open: boolean): void;
  frameWindow(): Window | null;
  detach(): void;
};

/** Геттеры читаются заново при каждом применении (`attach`, ответ на `serverSettings`) — своего хранения нет. */
export function createSelkiesBridge(
  getSettings: () => StreamSettings,
  getCapMbps: () => number,
): SelkiesBridge {
  let frame: HTMLIFrameElement | null = null;
  let statsOpen = false;

  const currentWindow = (): Window | null => frame?.contentWindow ?? null;

  // Iframe может быть ещё не готов или выгружаться — следующее применение догонит.
  const send = (message: SelkiesMessage): void => {
    const win = currentWindow();
    if (win === null) return;
    try {
      win.postMessage(message, window.location.origin);
    } catch {
      // см. выше
    }
  };

  const applyAll = (): void => {
    for (const message of settingsMessages(getSettings(), getCapMbps()))
      send(message);
    if (statsOpen) send({ type: "statsOpen", open: true });
  };

  const onMessage = (event: MessageEvent): void => {
    const data = event.data as { type?: unknown } | null | undefined;
    if (
      data !== null &&
      typeof data === "object" &&
      data.type === "serverSettings"
    )
      applyAll();
  };

  const detachListener = (): void => {
    try {
      currentWindow()?.removeEventListener("message", onMessage);
    } catch {
      // окно уже недоступно — переживём.
    }
  };

  return {
    attach(nextFrame) {
      detachListener();
      frame = nextFrame;
      try {
        currentWindow()?.addEventListener("message", onMessage);
      } catch {
        // см. выше
      }
      applyAll();
    },
    update(prev, next) {
      for (const message of changedSettingsMessages(prev, next, getCapMbps()))
        send(message);
    },
    setStatsOpen(open) {
      statsOpen = open;
      send({ type: "statsOpen", open });
    },
    frameWindow() {
      return currentWindow();
    },
    detach() {
      detachListener();
      frame = null;
    },
  };
}
