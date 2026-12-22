// Вывод `cg-session-stage`: первая строка — этап, необязательная `dialog <заголовок>` —
// модальное окно Steam. Окно сглаживается по 3 опросам подряд (2 с): окна, которые Steam
// показывает на мгновение, не дёргают отчёт оркестратору.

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

/** `current` уже сообщён отчётом; `candidate` ещё не набрал `DIALOG_POLLS` подряд. */
export interface DialogState {
  readonly current: string | null;
  readonly candidate: string | null;
  readonly streak: number;
}

const DIALOG_POLLS = 3;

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
    return streak >= DIALOG_POLLS
      ? { current: observed, candidate: observed, streak: 0 }
      : { current: state.current, candidate: observed, streak };
  }
  return { current: state.current, candidate: observed, streak: 1 };
};
