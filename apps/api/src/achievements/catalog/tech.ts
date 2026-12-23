import type { Facts, SessionFact, StreamSample } from "../Facts";
import { HOUR, MINUTE } from "../localTime";
import { playedSessions } from "../play";
import { count, type Rule, when } from "../Rule";

const section = "tech" as const;

/** Точка браузера — раз в 5 секунд; дольше трёх шагов без замера — уже неизвестность. */
const MAX_GAP = 15_000;

const longestStreak = (
  samples: ReadonlyArray<StreamSample>,
  fits: (sample: StreamSample) => boolean,
) => {
  let longest = 0;
  let from: number | null = null;
  let previous = 0;
  for (const sample of samples) {
    if (!fits(sample)) {
      from = null;
      continue;
    }
    if (from === null || sample.at - previous > MAX_GAP) from = sample.at;
    previous = sample.at;
    longest = Math.max(longest, sample.at - from);
  }
  return longest;
};

/** Сколько сессия простояла в очереди, пока не ушла из неё. */
const queuedMs = ({ marks }: SessionFact) =>
  marks.reduce((sum, { state, at }, index) => {
    const next = marks[index + 1];
    return state === "queued" && next !== undefined ? sum + next.at - at : sum;
  }, 0);

const playedAnd = (
  { plays, sessions }: Facts,
  fits: (session: SessionFact) => boolean,
) => {
  const played = new Set(
    playedSessions(plays).map(({ sessionId }) => sessionId),
  );
  return when(
    sessions.some((session) => played.has(session.id) && fits(session)),
  );
};

export const tech = {
  phoenix: {
    section,
    name: "Феникс",
    how: "Вернись в игру после обрыва связи",
    rarity: "rare",
    check: ({ sessions }) =>
      when(
        sessions.some(({ marks }) =>
          marks.some(
            ({ state }, index) =>
              state === "disconnected" && marks[index + 1]?.state === "playing",
          ),
        ),
      ),
  },
  crystal: {
    section,
    name: "Чистый канал",
    how: "Играй час без единой потери",
    rarity: "epic",
    check: ({ stream }) =>
      when(longestStreak(stream, ({ loss }) => loss === 0) >= HOUR),
  },
  patience: {
    section,
    name: "Терпение",
    how: "Отстой очередь дольше 10 минут",
    rarity: "rare",
    check: (facts) =>
      playedAnd(facts, (session) => queuedMs(session) > 10 * MINUTE),
  },
  toaster: {
    section,
    name: "Тостер",
    how: "Попади в игру быстрее чем за 30 секунд",
    rarity: "rare",
    check: (facts) =>
      playedAnd(
        facts,
        ({ createdAt, visibleAt }) =>
          visibleAt !== null && visibleAt - createdAt < 30_000,
      ),
  },
  mover: {
    section,
    name: "Грузчик",
    how: "Дождись установки игры больше 100 ГБ",
    rarity: "rare",
    check: (facts) =>
      playedAnd(facts, ({ installedBytes }) => (installedBytes ?? 0) >= 100e9),
  },
  grill: {
    section,
    name: "На полную",
    how: "Загрузи видеокарту на 99% на 10 минут",
    rarity: "rare",
    check: ({ stream }) =>
      when(longestStreak(stream, ({ gpu }) => (gpu ?? 0) >= 99) >= 10 * MINUTE),
  },
  phone: {
    section,
    name: "Карманный монстр",
    how: "Сыграй с телефона",
    rarity: "common",
    check: ({ playedWith }) => when(playedWith.has("phone")),
  },
  portal: {
    section,
    name: "Телепорт",
    how: "Начни на одном устройстве и продолжи на другом, не выходя из игры",
    rarity: "epic",
    check: ({ devices }) =>
      when(
        devices.some(({ sessionId, deviceId }) =>
          devices.some(
            (other) =>
              other.sessionId === sessionId && other.deviceId !== deviceId,
          ),
        ),
      ),
  },
  "three-devices": {
    section,
    name: "Тройник",
    how: "Поиграй с трёх разных устройств",
    rarity: "rare",
    check: ({ devices }) =>
      count(new Set(devices.map(({ deviceId }) => deviceId)).size, 3),
  },
} satisfies Record<string, Rule>;
