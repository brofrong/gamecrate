// Вывод `cg-session-stage`: первая строка — этап, необязательная `dialog <заголовок>` —
// модальное окно Steam. Окно сглаживается по 2 опросам подряд, чтобы дребезг
// ответа скрипта не дёргал отчёт оркестратору.

/** `dialog: null` — окна нет. */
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

/** `current` уже сообщён отчётом; `candidate` ещё не набрал 2 опроса подряд. */
export interface DialogState {
  readonly current: string | null;
  readonly candidate: string | null;
  readonly streak: number;
}

export const initialDialogState: DialogState = {
  current: null,
  candidate: null,
  streak: 0,
};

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
