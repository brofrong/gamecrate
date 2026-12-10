import { type GameEnd, type GameEndReason, SessionStage } from "@cg/rpc";

/**
 * `code 128+n` при n в 1..64 — так bash отдаёт смерть от сигнала, это `crash`;
 * `code 255` и прочие выше 192 — обычный код ошибки.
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

/** Код выхода `cg-egs-launch`: Legendary не вошёл в Epic кодом обмена (контракт образа). */
export const EGS_LOGIN_EXIT_CODE = 3;

export const parseEgsExitReason = (text: string): GameEndReason | undefined =>
  text.trim() === `code ${EGS_LOGIN_EXIT_CODE}` ? "epicLogin" : undefined;

/** Порядок этапов: отчёт только о более позднем, чем уже отправленный. */
export const stageRank = (stage: SessionStage | undefined) =>
  stage === undefined ? -1 : SessionStage.literals.indexOf(stage);

/** Этапы, которые печатает `cg-session-stage` (`computer` — до старта контейнера). */
export const isScriptStage = (stage: string): stage is SessionStage =>
  stage !== "computer" &&
  (SessionStage.literals as ReadonlyArray<string>).includes(stage);
