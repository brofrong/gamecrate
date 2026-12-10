import { type CloudStatus, isFinishing, type SessionView } from "@cg/rpc";

/** Запрос у обеих подписей один и тот же. */
export function playLabel(cloud: CloudStatus): "Играть" | "Установить" {
  return cloud._tag === "Ready" ? "Играть" : "Установить";
}

/**
 * `play.pending` — эта игра уже запускается; `play.disabled` — запускается другая или активная
 * сессия ещё не известна. `blocked` — активна сессия другой игры; `unavailable` — нет
 * подходящего воркера (подпись `noServerReason`).
 */
export type CardAction =
  | {
      readonly kind: "play";
      readonly pending: boolean;
      readonly disabled: boolean;
      readonly onPlay: () => void;
    }
  | { readonly kind: "resume"; readonly onResume: () => void }
  | { readonly kind: "blocked" }
  | { readonly kind: "unavailable" };

export type LibraryPlay = {
  /** Активная сессия пользователя; `undefined` — ещё не загружена. */
  readonly active: SessionView | null | undefined;
  readonly startingAppId: number | null;
  readonly onPlay: (appId: number) => void;
  readonly onResume: () => void;
};

/**
 * Одна активная сессия на пользователя. `resume`/`blocked` важнее `unavailable`: сессия уже
 * где-то идёт. Завершающаяся сессия (`isFinishing`) для кнопки как не активная: вернуться
 * в неё незачем, и другие игры она не блокирует.
 */

export function cardAction(
  game: { appId: number; available: boolean },
  play: LibraryPlay,
): CardAction {
  const { active, startingAppId } = play;
  const finishing = active != null && isFinishing(active);
  if (active && !finishing && active.appId === game.appId) {
    return { kind: "resume", onResume: play.onResume };
  }
  if (active && !finishing) return { kind: "blocked" };
  if (!game.available) return { kind: "unavailable" };
  return {
    kind: "play",
    pending: startingAppId === game.appId,
    disabled: active === undefined || startingAppId !== null,
    onPlay: () => play.onPlay(game.appId),
  };
}
