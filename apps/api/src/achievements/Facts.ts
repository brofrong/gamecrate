// Всё, что правилам нужно знать об игроке. Времена — местные миллисекунды (`localTime.ts`), игра и
// сессии — только после старта раздела.
import type { SessionState } from "@cg/db";
import type { Play } from "./play";

export type GameInfo = {
  readonly store: "steam" | "epic" | "own";
  /** Названия Steam по-русски; у игр Epic и «Из ящика» данных Steam нет. */
  readonly genres: ReadonlyArray<string>;
  readonly developers: ReadonlyArray<string>;
  readonly release: {
    readonly year: number;
    readonly day: number | null;
  } | null;
  readonly metacritic: number | null;
};

export type SessionFact = {
  readonly id: string;
  readonly appId: number;
  readonly createdAt: number;
  readonly ended: boolean;
  /** Кнопкой «Выйти» или «Отменить» на сайте. */
  readonly stopRequested: boolean;
  /** Выходом из самой игры. */
  readonly quit: boolean;
  /** Закрылась сама из-за простоя, а не по сбою, лимиту или обрыву. */
  readonly idledOut: boolean;
  readonly marks: ReadonlyArray<{
    readonly state: SessionState;
    readonly at: number;
  }>;
  /** Когда появилось окно игры. */
  readonly visibleAt: number | null;
  readonly shared: boolean;
  /** Размер на диске, если игру поставили для этой сессии целиком, а не обновили. */
  readonly installedBytes: number | null;
  /** Остаток лимита на конец сессии; `null` — лимита нет или сессию уже проверили. */
  readonly limitLeftMs: number | null;
};

export type GuestFact = {
  readonly keyboard: boolean;
  readonly mouse: boolean;
  readonly gamepad: boolean;
  readonly kicked: boolean;
};

/** Отметка про игру: засчитывается, если после неё в игру сыграли. */
export type GameMark = { readonly appId: number; readonly at: number };

export type StreamSample = {
  readonly at: number;
  readonly loss: number | null;
  readonly gpu: number | null;
};

export type Facts = {
  readonly now: number;
  readonly registeredAt: number;
  readonly plays: ReadonlyArray<Play>;
  readonly activeSessionId: string | null;
  /** Последние, от старых к новым. */
  readonly sessions: ReadonlyArray<SessionFact>;
  readonly games: ReadonlyMap<number, GameInfo>;
  readonly guests: ReadonlyArray<GuestFact>;
  readonly guestMinutes: ReadonlyArray<{
    readonly sessionId: string;
    readonly at: number;
  }>;
  readonly guestsTogether: number;
  readonly untouched: ReadonlyArray<GameMark>;
  readonly dormant: ReadonlyArray<GameMark>;
  readonly trending: ReadonlyArray<GameMark>;
  readonly pioneer: boolean;
  readonly unlocks: ReadonlyArray<number>;
  readonly steamAlmost: boolean;
  readonly steamComplete: boolean;
  /** Замеры последней сессии по возрастанию времени. */
  readonly stream: ReadonlyArray<StreamSample>;
  readonly steamLinked: boolean;
  readonly epicLinked: boolean;
  readonly epicEnabled: boolean;
  readonly librarySize: number;
  readonly tunedStream: boolean;
  readonly paidTariff: boolean;
  readonly paidDays: number;
  /** Лимит минут по тарифу; `null` — безлимит. */
  readonly minutesLeftMs: number | null;
  readonly maxSessionMinutes: number | null;
  readonly surveys: number;
  readonly bugReports: number;
  readonly confirmedBugs: number;
  /** `phone`, `app`, `browser`, `gamepad`. */
  readonly playedWith: ReadonlySet<string>;
  /** Минута игры в этой сессии на этом устройстве. */
  readonly devices: ReadonlyArray<{
    readonly sessionId: string;
    readonly deviceId: string;
  }>;
  /** На сколько сейчас сдвинуты от UTC пояса, из которых играли: одинаковые — не путешествие. */
  readonly zoneShifts: ReadonlySet<number>;
  readonly done: ReadonlySet<string>;
  /** Больше всего сессий с одним и тем же гостем. */
  readonly friendSessions: number;
  readonly rareUnlock: boolean;
  /** Нажал цену в «В тренде», и игра появилась в библиотеке. */
  readonly bought: boolean;
  readonly horror: ReadonlySet<number>;
  readonly opened: {
    readonly total: number;
    readonly secret: number;
    readonly holidays: number;
  };
};
