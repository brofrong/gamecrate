// Переписка — функция от прокрутки: любой кадр получается из одного `t`, поэтому прокрутка назад
// отматывает её без отдельного кода. Целая часть `t` — номер вопроса, дробная — его ход.

/** Вопрос набран и отправлен. */
export const SENT_AT = 0.34;
/** Пришёл ответ; до него собеседник печатает. */
export const ANSWERED_AT = 0.56;
/** Первый вопрос уже отвечен, когда телефон доезжает до экрана: пустой чат выглядел бы сломанным. */
export const START = 0.58;
/** Вопрос набран целиком чуть раньше отправки. */
const TYPED_AT = SENT_AT - 0.05;

export type ChatFrame = {
  /** Текущий вопрос. */
  index: number;
  /** Сколько вопросов отправлено. */
  sent: number;
  /** На сколько вопросов отвечено. */
  answered: number;
  /** Собеседник печатает. */
  typing: boolean;
  /** Набранная часть вопроса в поле ввода. */
  draft: string;
};

export const chatFrame = (
  t: number,
  questions: ReadonlyArray<string>,
): ChatFrame => {
  const index = Math.min(questions.length - 1, Math.max(0, Math.floor(t)));
  const part = t - index;
  const question = questions[index] ?? "";
  const isSent = part >= SENT_AT;
  const isAnswered = part >= ANSWERED_AT;
  return {
    index,
    sent: index + (isSent ? 1 : 0),
    answered: index + (isAnswered ? 1 : 0),
    typing: isSent && !isAnswered,
    draft: isSent
      ? ""
      : question.slice(0, Math.ceil((part / TYPED_AT) * question.length)),
  };
};

/** Прокрутка дорожки 0..1 → `t`. */
export const chatTime = (progress: number, count: number): number =>
  START + progress * (count - START);

/** Куда прокрутить дорожку (0..1), чтобы ответ на вопрос `index` уже пришёл. */
export const progressOf = (index: number, count: number): number =>
  Math.max(0, (index + 0.8 - START) / (count - START));
