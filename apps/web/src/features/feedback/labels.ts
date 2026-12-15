import type {
  FeedbackProblem,
  FeedbackStore,
  FeedbackWouldUse,
  SurveyAnswers,
} from "@cg/rpc";

export const STORE_OPTIONS: ReadonlyArray<readonly [FeedbackStore, string]> = [
  ["steam", "Steam"],
  ["epic", "Epic"],
  ["own", "Из ящика"],
];

export const PROBLEM_OPTIONS: ReadonlyArray<
  readonly [FeedbackProblem, string]
> = [
  ["lag", "Тормоза/задержка"],
  ["sound", "Звук"],
  ["controls", "Управление"],
  ["picture", "Картинка"],
  ["slowStart", "Долгая загрузка"],
  ["crash", "Вылет или зависание"],
];

export const WOULD_USE_OPTIONS: ReadonlyArray<
  readonly [FeedbackWouldUse, string]
> = [
  ["yes", "Да"],
  ["maybe", "Может быть"],
  ["no", "Нет"],
];

const labelOf = <T extends string>(
  options: ReadonlyArray<readonly [T, string]>,
  value: T,
): string => options.find(([option]) => option === value)?.[1] ?? value;

export const storeLabel = (store: FeedbackStore) =>
  labelOf(STORE_OPTIONS, store);
export const problemLabel = (problem: FeedbackProblem) =>
  labelOf(PROBLEM_OPTIONS, problem);
export const wouldUseLabel = (value: FeedbackWouldUse) =>
  labelOf(WOULD_USE_OPTIONS, value);

type TextAnswer = {
  [K in keyof SurveyAnswers]: SurveyAnswers[K] extends string ? K : never;
}[keyof SurveyAnswers];

/** Текстовые ответы опроса в порядке вопросов — их же подписи показывает админка. */
export const TEXT_QUESTIONS: ReadonlyArray<readonly [TextAnswer, string]> = [
  ["unclear", "Что было непонятно? Где пришлось думать или искать?"],
  ["problemsText", "Что сломалось или работало плохо?"],
  ["liked", "Что понравилось?"],
  ["change", "Что бы вы поменяли?"],
  ["wouldUseWhy", "Почему стали бы или не стали бы пользоваться?"],
  ["other", "Всё остальное"],
];

export const questionLabel = (key: TextAnswer): string =>
  labelOf(TEXT_QUESTIONS, key);
