// Раскладки живут на устройстве: у телефонов разные экраны, перенос только мешал бы.
import { defaultLayout, type Layout, parseLayout } from "./layout";

const STORAGE_KEY = "cg.gamepad.v1";

/** Гость номера игры не знает: раскладка общая, выбор — один на все игры. */
export type GameKey = number | "guest";
export type VisibilityChoice = "shown" | "hidden";

type Saved = {
  readonly common: Layout | null;
  readonly games: Readonly<Record<string, Layout>>;
  readonly choices: Readonly<Record<string, VisibilityChoice>>;
};

export type GamepadStore = {
  layout(key: GameKey): { readonly layout: Layout; readonly own: boolean };
  common(): Layout;
  saveCommon(layout: Layout): void;
  saveGame(appId: number, layout: Layout): void;
  dropGame(appId: number): void;
  choice(key: GameKey): VisibilityChoice | null;
  setChoice(key: GameKey, choice: VisibilityChoice): void;
};

const empty: Saved = { common: null, games: {}, choices: {} };

const entries = (value: unknown): ReadonlyArray<[string, unknown]> =>
  typeof value === "object" && value !== null ? Object.entries(value) : [];

const parseSaved = (raw: string): Saved => {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (typeof value !== "object" || value === null) return empty;
  const { common, games, choices } = value as Record<string, unknown>;
  return {
    common: parseLayout(common),
    games: Object.fromEntries(
      entries(games).flatMap(([id, layout]) => {
        const parsed = parseLayout(layout);
        return parsed === null ? [] : [[id, parsed]];
      }),
    ),
    choices: Object.fromEntries(
      entries(choices).flatMap(([id, choice]) =>
        choice === "shown" || choice === "hidden" ? [[id, choice]] : [],
      ),
    ),
  };
};

export function createGamepadStore(
  storage: () => Pick<Storage, "getItem" | "setItem">,
): GamepadStore {
  /** Последнее значение, если хранилище запрещено (приватный режим) или переполнено. */
  let memory: Saved = empty;
  let denied = false;

  // Читаем заново каждый раз: иначе две вкладки перетирали бы правки друг друга.
  const read = (): Saved => {
    if (denied) return memory;
    try {
      const raw = storage().getItem(STORAGE_KEY);
      return raw === null ? empty : parseSaved(raw);
    } catch {
      return memory;
    }
  };

  const write = (saved: Saved) => {
    memory = saved;
    try {
      storage().setItem(STORAGE_KEY, JSON.stringify(saved));
      denied = false;
    } catch {
      denied = true;
    }
  };

  const common = () => read().common ?? defaultLayout;

  return {
    common,
    layout(key) {
      const own = key === "guest" ? undefined : read().games[key];
      return { layout: own ?? common(), own: own !== undefined };
    },
    saveCommon(layout) {
      write({ ...read(), common: layout });
    },
    saveGame(appId, layout) {
      const saved = read();
      write({ ...saved, games: { ...saved.games, [appId]: layout } });
    },
    dropGame(appId) {
      const saved = read();
      const { [appId]: _dropped, ...games } = saved.games;
      write({ ...saved, games });
    },
    choice(key) {
      return read().choices[key] ?? null;
    },
    setChoice(key, choice) {
      const saved = read();
      write({ ...saved, choices: { ...saved.choices, [key]: choice } });
    },
  };
}

export const gamepadStore = createGamepadStore(() => window.localStorage);
