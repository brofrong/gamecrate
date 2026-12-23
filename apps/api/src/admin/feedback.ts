// Отзывы игроков для админки. Байты картинок сюда не идут: их отдаёт
// `GET /api/admin/feedback-images/:id` (`feedback/imagesRoute.ts`).
import { Db, feedback, feedbackImages, games, user } from "@cg/db";
import {
  type AdminFeedback,
  type AdminFeedbackImage,
  type FeedbackKind,
  isSyntheticEmail,
  SurveyAnswers,
} from "@cg/rpc";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { Effect, Option, Schema } from "effect";

const LIST_LIMIT = 200;

const decodeAnswers = Schema.decodeUnknownOption(SurveyAnswers);

export const listFeedback = (
  kind: FeedbackKind | undefined,
): Effect.Effect<ReadonlyArray<AdminFeedback>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        id: feedback.id,
        kind: feedback.kind,
        createdAt: feedback.createdAt,
        userId: feedback.userId,
        userName: user.name,
        userEmail: user.email,
        sessionId: feedback.sessionId,
        appId: feedback.appId,
        gameName: games.name,
        answers: feedback.answers,
        text: feedback.text,
        page: feedback.page,
        userAgent: feedback.userAgent,
        confirmedAt: feedback.confirmedAt,
      })
      .from(feedback)
      .innerJoin(user, eq(user.id, feedback.userId))
      .leftJoin(games, eq(games.appId, feedback.appId))
      .where(kind === undefined ? undefined : eq(feedback.kind, kind))
      .orderBy(desc(feedback.createdAt), desc(feedback.id))
      .limit(LIST_LIMIT);
    const images =
      rows.length === 0
        ? []
        : yield* db
            .select({
              id: feedbackImages.id,
              feedbackId: feedbackImages.feedbackId,
              slot: feedbackImages.slot,
            })
            .from(feedbackImages)
            .where(
              inArray(
                feedbackImages.feedbackId,
                rows.map((row) => row.id),
              ),
            )
            .orderBy(asc(feedbackImages.position));
    const byFeedback = new Map<string, Array<AdminFeedbackImage>>();
    for (const image of images) {
      const list = byFeedback.get(image.feedbackId) ?? [];
      list.push({ id: image.id, slot: image.slot });
      byFeedback.set(image.feedbackId, list);
    }
    return rows.map((row): AdminFeedback => ({
      id: row.id,
      kind: row.kind,
      createdAt: row.createdAt.toISOString(),
      userId: row.userId,
      userName: row.userName,
      userEmail: isSyntheticEmail(row.userEmail) ? null : row.userEmail,
      sessionId: row.sessionId,
      appId: row.appId,
      gameName: row.gameName,
      answers:
        row.answers === null
          ? null
          : Option.getOrNull(decodeAnswers(row.answers)),
      text: row.text,
      page: row.page,
      userAgent: row.userAgent,
      images: byFeedback.get(row.id) ?? [],
      confirmed: row.confirmedAt !== null,
    }));
  }).pipe(Effect.orDie);

export const setBugConfirmed = (
  id: string,
  confirmed: boolean,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Db.use((db) =>
    db
      .update(feedback)
      .set({ confirmedAt: confirmed ? now : null })
      .where(and(eq(feedback.id, id), eq(feedback.kind, "bug")))
      .returning({ id: feedback.id }),
  ).pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orDie,
  );
