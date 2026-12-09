// Разбор вывода `cg-session-stage` (задача 4, план «Окна Steam при запуске»):
// первая строка — этап запуска, необязательная строка `dialog <заголовок>` —
// открытое модальное окно Steam-клиента. Второе — сглаживание наблюдений окна
// в 2 опроса подряд (как и у самого этапа «появилось»/«пропало»), чтобы
// разовое дребезжание ответа скрипта не дёргало отчёт оркестратору.

/** Разобранный вывод `cg-session-stage`: этап и текущее окно (нет — `null`). */
export const parseStageOutput = (
  stdout: string,
): { stage: string; dialog: string | null } => {
  const lines = stdout.split("\n").map((line) => line.replace(/\r$/, ""));
  const stage = lines.find((line) => line.trim().length > 0)?.trim() ?? "";
  const dialogLine = lines.find((line) => line.startsWith("dialog "));
  const dialog =
    dialogLine === undefined
      ? null
      : dialogLine.slice("dialog ".length).trim() || null;
  return { stage, dialog };
};

/**
 * Сглаженное состояние окна Steam: `current` — то, что уже сообщено отчётом;
 * `candidate`/`streak` — наблюдение, которое пока не набрало 2 подряд опроса.
 */
export interface DialogState {
  readonly current: string | null;
  readonly candidate: string | null;
  readonly streak: number;
}

/** Начальное состояние: окна нет, наблюдений не было. */
export const initialDialogState: DialogState = {
  current: null,
  candidate: null,
  streak: 0,
};

/**
 * Следующее состояние по новому наблюдению `observed` (заголовок окна или
 * `null`, если окна нет). `current` меняется на `observed`, когда одно и то же
 * значение, отличное от `current`, наблюдается 2 опроса подряд; одиночное
 * отличающееся наблюдение становится кандидатом и не меняет `current`.
 */
export const nextDialog = (
  state: DialogState,
  observed: string | null,
): DialogState => {
  if (observed === state.current)
    return { current: state.current, candidate: observed, streak: 0 };
  if (state.streak > 0 && observed === state.candidate) {
    const streak = state.streak + 1;
    return streak >= 2
      ? { current: observed, candidate: observed, streak: 0 }
      : { current: state.current, candidate: observed, streak };
  }
  return { current: state.current, candidate: observed, streak: 1 };
};
