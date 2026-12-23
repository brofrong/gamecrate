import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { FeedbackImageSlot, FeedbackKind, SurveyAnswers } from "../feedback";

/** Картинка отзыва; файл отдаёт `GET /api/admin/feedback-images/<id>` только админу. */
export const AdminFeedbackImage = Schema.Struct({
  id: Schema.String,
  slot: FeedbackImageSlot,
});
export type AdminFeedbackImage = typeof AdminFeedbackImage.Type;

/**
 * Отзыв для админки. У опроса `answers` и игра сессии, у баг-репорта — `text` и `page`
 * (адрес страницы, где нажали жучок) и `userAgent`.
 */
export const AdminFeedback = Schema.Struct({
  id: Schema.String,
  kind: FeedbackKind,
  createdAt: Schema.String,
  userId: Schema.String,
  userName: Schema.String,
  userEmail: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(Schema.String),
  appId: Schema.NullOr(Schema.Int),
  gameName: Schema.NullOr(Schema.String),
  answers: Schema.NullOr(SurveyAnswers),
  text: Schema.NullOr(Schema.String),
  page: Schema.NullOr(Schema.String),
  userAgent: Schema.NullOr(Schema.String),
  images: Schema.Array(AdminFeedbackImage),
  /** Баг-репорт признан ошибкой; у опроса всегда `false`. */
  confirmed: Schema.Boolean,
});
export type AdminFeedback = typeof AdminFeedback.Type;

/** Новые сверху, до 200 штук; `kind` не задан — все. */
export const feedbackRpcs = {
  list: Rpc.make("admin.feedback.list", {
    payload: { kind: Schema.optional(FeedbackKind) },
    success: Schema.Array(AdminFeedback),
  }),
  /** `false` — такого баг-репорта нет. */
  setConfirmed: Rpc.make("admin.feedback.setConfirmed", {
    payload: { id: Schema.String, confirmed: Schema.Boolean },
    success: Schema.Boolean,
  }),
};
