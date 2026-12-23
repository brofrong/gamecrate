import type { Facts, GuestFact } from "../Facts";
import { HOUR, msOfDay } from "../localTime";
import { largest } from "../play";
import { count, type Rule, when } from "../Rule";

const section = "friends" as const;

const anyGuest =
  (fits: (guest: GuestFact) => boolean) =>
  ({ guests }: Facts) =>
    when(guests.some(fits));

export const friends = {
  "open-door": {
    section,
    name: "Заходи, открыто",
    how: "Поделись ссылкой на свою игру",
    rarity: "common",
    check: ({ sessions }) => when(sessions.some(({ shared }) => shared)),
  },
  "not-alone": {
    section,
    name: "Не один",
    how: "Дождись первого гостя",
    rarity: "common",
    check: ({ guests }) => when(guests.length > 0),
  },
  "full-sofa": {
    section,
    name: "Полный диван",
    how: "Собери трёх гостей одновременно",
    rarity: "rare",
    check: ({ guestsTogether }) => when(guestsTogether >= 3),
  },
  stadium: {
    section,
    name: "Стадион",
    how: "Собери 10 зрителей сразу",
    rarity: "legendary",
    check: ({ guestsTogether }) => when(guestsTogether >= 10),
  },
  "spare-keyboard": {
    section,
    name: "Запасная клавиатура",
    how: "Дай гостю клавиатуру",
    rarity: "common",
    check: anyGuest(({ keyboard }) => keyboard),
  },
  "take-the-wheel": {
    section,
    name: "Рули ты",
    how: "Передай гостю мышь",
    rarity: "common",
    check: anyGuest(({ mouse }) => mouse),
  },
  "split-screen": {
    section,
    name: "Пополам",
    how: "Играй с гостем на двух геймпадах",
    rarity: "rare",
    check: anyGuest(({ gamepad }) => gamepad),
  },
  "four-hands": {
    section,
    name: "В четыре руки",
    how: "Проведи час в игре вместе с гостем",
    rarity: "rare",
    check: ({ guestMinutes }) => {
      const bySession = new Map<string, number>();
      for (const { sessionId } of guestMinutes)
        bySession.set(sessionId, (bySession.get(sessionId) ?? 0) + 1);
      return when(largest(bySession.values()) >= 60);
    },
  },
  "party-soul": {
    section,
    name: "Душа компании",
    how: "Прими 10 гостей",
    rarity: "epic",
    check: ({ guests }) => count(guests.length, 10),
  },
  sleepover: {
    section,
    name: "Ночёвка",
    how: "Играй с гостем после полуночи",
    rarity: "rare",
    check: ({ guestMinutes }) =>
      when(guestMinutes.some(({ at }) => msOfDay(at) < 5 * HOUR)),
  },
  slippers: {
    section,
    name: "В гостях хорошо",
    how: "Зайди по чужой ссылке",
    rarity: "common",
    check: ({ done }) => when(done.has("guest-visit")),
  },
  partner: {
    section,
    name: "Напарник",
    how: "Сыграй с одним и тем же другом 5 раз",
    rarity: "epic",
    check: ({ friendSessions }) => count(friendSessions, 5),
  },
  "word-of-mouth": {
    section,
    name: "Сарафанное радио",
    how: "Приведи друга, который зарегистрируется",
    rarity: "epic",
    check: ({ done }) => when(done.has("invited")),
  },
  "show-off": {
    section,
    name: "Есть чем похвастаться",
    how: "Скачай картинку со своим месяцем",
    rarity: "common",
    check: ({ done }) => when(done.has("month-card")),
  },
  bouncer: {
    section,
    name: "Вышибала",
    how: "Выгони гостя",
    rarity: "rare",
    secret: true,
    check: anyGuest(({ kicked }) => kicked),
  },
} satisfies Record<string, Rule>;
