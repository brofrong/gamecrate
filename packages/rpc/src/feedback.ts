// Отзывы игроков: опрос после сессии и баг-репорт из шапки. Скриншоты идут в том же RPC
// base64-строкой: браузер заранее ужимает их в JPEG до `FEEDBACK_MAX_IMAGE_BYTES`.
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AuthMiddleware } from "./auth";
import { feedbackImageSlots, feedbackKinds } from "./literals";

export const FEEDBACK_MAX_IMAGES = 6;
export const FEEDBACK_MAX_IMAGE_BYTES = 1024 * 1024;
export const FEEDBACK_MAX_TEXT = 4000;
/** Плашка опроса висит по сессиям, кончившимся не раньше этого срока. */
export const FEEDBACK_SURVEY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

export const FeedbackKind = Schema.Literals(feedbackKinds);
export type FeedbackKind = typeof FeedbackKind.Type;

export const FeedbackStore = Schema.Literals(["steam", "epic", "own"]);
export type FeedbackStore = typeof FeedbackStore.Type;

export const FeedbackProblem = Schema.Literals([
  "lag",
  "sound",
  "controls",
  "picture",
  "slowStart",
  "crash",
]);
export type FeedbackProblem = typeof FeedbackProblem.Type;

export const FeedbackWouldUse = Schema.Literals(["yes", "maybe", "no"]);
export type FeedbackWouldUse = typeof FeedbackWouldUse.Type;

/** К какому вопросу приложена картинка: `problems` и `other` — опрос, `bug` — баг-репорт. */
export const FeedbackImageSlot = Schema.Literals(feedbackImageSlots);
export type FeedbackImageSlot = typeof FeedbackImageSlot.Type;

const FeedbackText = Schema.String.check(
  Schema.isMaxLength(FEEDBACK_MAX_TEXT),
);

/** JPEG в base64 без префикса `data:`; сервер проверяет сигнатуру и размер после декодирования. */
export const FeedbackImageUpload = Schema.Struct({
  slot: FeedbackImageSlot,
  base64: Schema.String.check(
    Schema.isMaxLength(Math.ceil(FEEDBACK_MAX_IMAGE_BYTES / 3) * 4),
  ),
});
export type FeedbackImageUpload = typeof FeedbackImageUpload.Type;

const FeedbackImages = Schema.Array(FeedbackImageUpload).check(
  Schema.isMaxLength(FEEDBACK_MAX_IMAGES),
);

/** Все поля необязательны: пустая строка, `null` или пустой список — «не ответил». */
export const SurveyAnswers = Schema.Struct({
  rating: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
  ),
  store: Schema.NullOr(FeedbackStore),
  unclear: FeedbackText,
  problems: Schema.Array(FeedbackProblem),
  problemsText: FeedbackText,
  liked: FeedbackText,
  change: FeedbackText,
  wouldUse: Schema.NullOr(FeedbackWouldUse),
  wouldUseWhy: FeedbackText,
  other: FeedbackText,
});
export type SurveyAnswers = typeof SurveyAnswers.Type;

/** Последняя кончившаяся сессия игрока без отзыва и без отказа от него. */
export const PendingSurvey = Schema.Struct({
  sessionId: Schema.String,
  appId: Schema.Int,
  gameName: Schema.String,
  store: FeedbackStore,
});
export type PendingSurvey = typeof PendingSurvey.Type;

/** Сессии нет, она чужая, ещё идёт или по ней уже есть отзыв либо отказ. */
export class FeedbackSessionUnavailable extends Schema.TaggedError<FeedbackSessionUnavailable>()(
  "FeedbackSessionUnavailable",
  {},
) {}

/** Картинка не JPEG или больше лимита после декодирования. */
export class FeedbackImageInvalid extends Schema.TaggedError<FeedbackImageInvalid>()(
  "FeedbackImageInvalid",
  {},
) {}

export const FeedbackRpcs = RpcGroup.make(
  Rpc.make("feedback.pending", { success: Schema.NullOr(PendingSurvey) }),
  Rpc.make("feedback.dismiss", {
    payload: { sessionId: Schema.String },
  }),
  Rpc.make("feedback.submitSurvey", {
    payload: {
      sessionId: Schema.String,
      answers: SurveyAnswers,
      images: FeedbackImages,
    },
    error: Schema.Union([FeedbackSessionUnavailable, FeedbackImageInvalid]),
  }),
  Rpc.make("feedback.reportBug", {
    payload: {
      text: FeedbackText,
      page: Schema.String.check(Schema.isMaxLength(500)),
      images: FeedbackImages,
    },
    error: FeedbackImageInvalid,
  }),
).middleware(AuthMiddleware);
