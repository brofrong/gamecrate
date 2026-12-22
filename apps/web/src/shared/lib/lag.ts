// Причина лага по средним за несколько секунд: сеть, компьютер игрока, сервер или сама игра.
import type { GameFrames, StreamPoint } from "@cg/rpc";
import { pluralize } from "./plural";

export type LagMeasures = Omit<StreamPoint, "ageMs" | "mbps">;

/** Порядок — порядок причин в выводе и дорожек на графике. */
export const lagKinds = ["network", "device", "server", "game"] as const;
export type LagKind = (typeof lagKinds)[number];

/** `severity` — во сколько раз хуже порога; сравнивает случаи одной причины. */
export type LagCause = {
  readonly kind: LagKind;
  readonly text: string;
  readonly severity: number;
};

export const lagTitles: Record<LagKind, string> = {
  network: "Лагает сеть",
  device: "Не успевает компьютер",
  server: "Не успевает сервер",
  game: "Лагает игра",
};

export const BAD_LOSS_PERCENT = 2;
export const BAD_RTT_MS = 100;
/** Буфер WebRTC растёт, когда кадры приходят рывками. */
const BAD_JITTER_MS = 80;
/** Кадр при 60 FPS — 16,7 мс: декодер медленнее уже не успевает. */
export const SLOW_DECODE_MS = 16;
const BAD_DROPPED_PER_SECOND = 5;
/** Доля дошедших кадров; меньше — часть потерялась по дороге. */
const MIN_RECEIVED_SHARE = 0.8;
const TARGET_FPS = 60;
const MIN_ENCODED_FPS = 45;
/** Чуть ниже 30: игры с таким потолком не лагают. */
export const BAD_GAME_FPS = 28;
/** Ниже — лаг, только если сервер занят полностью: иначе игра сама держит такой FPS. */
const BUSY_GAME_FPS = 50;
const BUSY_PERCENT = 95;
const BAD_GAME_GAP_MS = 250;

const number = (value: number, digits = 0) =>
  value.toLocaleString("ru-RU", { maximumFractionDigits: digits });

const frames = (count: number) =>
  `${number(count)} ${pluralize(Math.round(count), "кадр", "кадра", "кадров")}`;

const atLeast = (value: number | null, limit: number): value is number =>
  value !== null && value >= limit;

type Found = Omit<LagCause, "kind"> | undefined;

const deviceLag = (m: LagMeasures): Found => {
  if (atLeast(m.decodeMs, SLOW_DECODE_MS))
    return {
      text: `${number(m.decodeMs)} мс на кадр`,
      severity: m.decodeMs / SLOW_DECODE_MS,
    };
  if (atLeast(m.framesDropped, BAD_DROPPED_PER_SECOND))
    return {
      text: `пропускает ${frames(m.framesDropped)} в секунду`,
      severity: m.framesDropped / BAD_DROPPED_PER_SECOND,
    };
  return undefined;
};

const networkLag = (m: LagMeasures, deviceBusy: boolean): Found => {
  if (atLeast(m.lossPercent, BAD_LOSS_PERCENT))
    return {
      text: `потери ${number(m.lossPercent, 1)} %`,
      severity: m.lossPercent / BAD_LOSS_PERCENT,
    };
  if (atLeast(m.rttMs, BAD_RTT_MS))
    return {
      text: `пинг ${number(m.rttMs)} мс`,
      severity: m.rttMs / BAD_RTT_MS,
    };
  if (atLeast(m.jitterMs, BAD_JITTER_MS))
    return {
      text: "кадры приходят неровно",
      severity: m.jitterMs / BAD_JITTER_MS,
    };
  // Занятый компьютер тоже показывает меньше кадров — это не вина сети.
  if (
    !deviceBusy &&
    m.fps !== null &&
    m.encodedFps !== null &&
    m.fps < m.encodedFps * MIN_RECEIVED_SHARE
  )
    return {
      text: `доходит ${frames(m.fps)} из ${number(m.encodedFps)}`,
      severity: m.encodedFps / Math.max(m.fps, 1),
    };
  return undefined;
};

const serverLag = (m: LagMeasures): Found =>
  m.encodedFps !== null && m.encodedFps < MIN_ENCODED_FPS
    ? {
        text: `отправляет ${frames(m.encodedFps)} из ${TARGET_FPS}`,
        severity: MIN_ENCODED_FPS / Math.max(m.encodedFps, 1),
      }
    : undefined;

const gameLag = (m: LagMeasures, game: GameFrames | null): Found => {
  if (game === null) return undefined;
  const { fps, maxGapMs } = game;
  const slow = `${number(fps)} FPS`;
  const severity = TARGET_FPS / Math.max(fps, 1);
  if (fps < BUSY_GAME_FPS && atLeast(m.gpuPercent, BUSY_PERCENT))
    return {
      text: `${slow}, видеокарта занята на ${number(m.gpuPercent)} %`,
      severity,
    };
  if (fps < BUSY_GAME_FPS && atLeast(m.cpuPercent, BUSY_PERCENT))
    return {
      text: `${slow}, процессор занят на ${number(m.cpuPercent)} %`,
      severity,
    };
  if (maxGapMs >= BAD_GAME_GAP_MS)
    return {
      text: `замерла на ${number(maxGapMs / 1000, 1)} с`,
      severity: maxGapMs / BAD_GAME_GAP_MS,
    };
  return fps < BAD_GAME_FPS ? { text: slow, severity } : undefined;
};

/** Пусто — лагать нечему (или замеров нет). */
export function lagCauses(
  measures: LagMeasures,
  game: GameFrames | null,
): ReadonlyArray<LagCause> {
  const device = deviceLag(measures);
  const found: Record<LagKind, Found> = {
    network: networkLag(measures, device !== undefined),
    device,
    server: serverLag(measures),
    game: gameLag(measures, game),
  };
  return lagKinds.flatMap((kind) => {
    const cause = found[kind];
    return cause === undefined
      ? []
      : [
          {
            kind,
            text: `${lagTitles[kind]}: ${cause.text}`,
            severity: cause.severity,
          },
        ];
  });
}
