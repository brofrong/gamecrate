import type { FeedbackImageUpload, SurveyAnswers } from "@cg/rpc";
import { Api } from "@/shared/rpc";

/** Ключ реактивности отзывов: ответ на опрос и отказ перезапрашивают `feedback.pending`. */
const feedbackKeys = ["feedback"] as const;

/** Последняя кончившаяся сессия без отзыва; `null` — карточку не показываем. */
export const feedbackPendingAtom = Api.query("feedback.pending", undefined, {
  reactivityKeys: feedbackKeys,
});

export const dismissFeedbackAtom = Api.mutation("feedback.dismiss");
export const dismissFeedbackArgs = (sessionId: string) =>
  ({ payload: { sessionId }, reactivityKeys: feedbackKeys }) as const;

export const submitSurveyAtom = Api.mutation("feedback.submitSurvey");
export const submitSurveyArgs = (
  sessionId: string,
  answers: SurveyAnswers,
  images: ReadonlyArray<FeedbackImageUpload>,
) =>
  ({
    payload: { sessionId, answers, images },
    reactivityKeys: feedbackKeys,
  }) as const;

export const reportBugAtom = Api.mutation("feedback.reportBug");
