// Разбор ответов скриптов образа: конец игры и этап запуска.
import { type GameEnd, type GameEndReason, SessionStage } from "@cg/rpc";

/**
 * Строка `cg-game-exit` → чем закончилась игра: `code 0` — `quit`, `code n`
 * — `error`, но `code 128+n` при сигнале n в 1..64 (так bash отдаёт смерть
 * от сигнала; `code 255` и прочие выше 192 — обычный код ошибки) и
 * `signal n` — `crash`; иначе `unknown`.
 */
export const parseGameExit = (
  text: string,
): Extract<GameEnd, "quit" | "crash" | "error" | "unknown"> => {
  const match = /^(code|signal) (\d+)$/.exec(text.trim());
  if (match === null) return "unknown";
  const n = Number(match[2]);
  if (match[1] === "signal") return "crash";
  if (n === 0) return "quit";
  return n >= 129 && n <= 192 ? "crash" : "error";
};

/**
 * Код выхода `cg-egs-launch`, когда Legendary не вошёл в Epic Games кодом обмена
 * (код пуст или вход не удался, контракт образа).
 */
export const EGS_LOGIN_EXIT_CODE = 3;

/**
 * Строка `cg-game-exit` EGS-игры → особая причина выхода: `code 3` —
 * `epicLogin` (вход в Epic внутри сессии не удался); иначе причины нет.
 */
export const parseEgsExitReason = (text: string): GameEndReason | undefined =>
  text.trim() === `code ${EGS_LOGIN_EXIT_CODE}` ? "epicLogin" : undefined;

/** Порядок этапов: отчёт только о более позднем, чем уже отправленный. */
export const stageRank = (stage: SessionStage | undefined) =>
  stage === undefined ? -1 : SessionStage.literals.indexOf(stage);

/** Этапы, которые печатает `cg-session-stage` (`computer` — до старта контейнера). */
export const isScriptStage = (stage: string): stage is SessionStage =>
  stage !== "computer" &&
  (SessionStage.literals as ReadonlyArray<string>).includes(stage);
