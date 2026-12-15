import {
  CurrentUser,
  FeedbackImageInvalid,
  FeedbackRpcs,
  FeedbackSessionUnavailable,
} from "@cg/rpc";
import { DateTime, Effect } from "effect";
import * as FeedbackRepo from "./FeedbackRepo";

const decodeOrFail = (
  images: Parameters<typeof FeedbackRepo.decodeImages>[0],
) => {
  const decoded = FeedbackRepo.decodeImages(images);
  return decoded === undefined
    ? Effect.fail(new FeedbackImageInvalid())
    : Effect.succeed(decoded);
};

export const FeedbackRpcHandlers = FeedbackRpcs.toLayer({
  "feedback.pending": () =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      const now = yield* DateTime.nowAsDate;
      return yield* FeedbackRepo.pending(current.id, now);
    }),
  "feedback.dismiss": ({ sessionId }) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      yield* FeedbackRepo.dismiss(current.id, sessionId);
    }),
  "feedback.submitSurvey": ({ sessionId, answers, images }) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      const decoded = yield* decodeOrFail(images);
      const outcome = yield* FeedbackRepo.submitSurvey(
        current.id,
        sessionId,
        answers,
        decoded,
      );
      if (outcome === "unavailable")
        return yield* Effect.fail(new FeedbackSessionUnavailable());
    }),
  // User-Agent клиент может подменить в сообщении RPC; он здесь только для справки админу.
  "feedback.reportBug": ({ text, page, images }, { headers }) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      const decoded = yield* decodeOrFail(images);
      const userAgent = headers["user-agent"]?.slice(0, 500) ?? null;
      yield* FeedbackRepo.reportBug(
        current.id,
        { text, page, userAgent },
        decoded,
      );
    }),
});
