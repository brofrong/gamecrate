// Факты для тестов правил: пустой игрок и короткая запись времени «2026-12-23 22:00».
import type {
  Facts,
  GameInfo,
  SessionFact,
} from "../../src/achievements/Facts";
import { MINUTE } from "../../src/achievements/localTime";
import type { Play } from "../../src/achievements/play";

export const at = (text: string) => Date.parse(`${text.replace(" ", "T")}Z`);

let counter = 0;

/** Отрезок игры; без `session` каждый раз новая сессия. */
export const play = (
  start: string | number,
  minutes: number,
  over: { readonly session?: string; readonly app?: number } = {},
): Play => {
  const from = typeof start === "number" ? start : at(start);
  return {
    sessionId: over.session ?? `play-${counter++}`,
    appId: over.app ?? 1,
    start: from,
    end: from + minutes * MINUTE,
  };
};

export const session = (over: Partial<SessionFact> = {}): SessionFact => ({
  id: "s",
  appId: 1,
  createdAt: at("2026-12-23 12:00"),
  ended: true,
  stopRequested: false,
  quit: false,
  idledOut: false,
  marks: [],
  visibleAt: null,
  shared: false,
  installedBytes: null,
  limitLeftMs: null,
  ...over,
});

export const steamGame = (over: Partial<GameInfo> = {}): GameInfo => ({
  store: "steam",
  genres: [],
  developers: [],
  release: null,
  metacritic: null,
  ...over,
});

export const facts = (over: Partial<Facts> = {}): Facts => ({
  now: at("2026-12-23 23:00"),
  registeredAt: at("2026-10-26 12:00"),
  plays: [],
  activeSessionId: null,
  sessions: [],
  games: new Map(),
  guests: [],
  guestMinutes: [],
  guestsTogether: 0,
  untouched: [],
  dormant: [],
  trending: [],
  pioneer: false,
  unlocks: [],
  steamAlmost: false,
  steamComplete: false,
  stream: [],
  steamLinked: false,
  epicLinked: false,
  epicEnabled: true,
  librarySize: 0,
  tunedStream: false,
  paidTariff: false,
  paidDays: 0,
  minutesLeftMs: null,
  maxSessionMinutes: null,
  surveys: 0,
  bugReports: 0,
  confirmedBugs: 0,
  playedWith: new Set(),
  devices: [],
  zoneShifts: new Set(),
  done: new Set(),
  friendSessions: 0,
  rareUnlock: false,
  bought: false,
  horror: new Set(),
  opened: { total: 0, secret: 0, holidays: 0 },
  ...over,
});
