import {
  Db,
  feedback,
  feedbackDismissals,
  feedbackImages,
  games,
  sessions,
} from "@cg/db";
import {
  FEEDBACK_MAX_IMAGE_BYTES,
  FEEDBACK_SURVEY_WINDOW_MS,
  type FeedbackImageSlot,
  type FeedbackImageUpload,
  type FeedbackStore,
  isEgsAppId,
  isOwnAppId,
  type PendingSurvey,
  type SurveyAnswers,
} from "@cg/rpc";
import { and, desc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { violatedConstraint } from "../dbErrors";

const SURVEY_UNIQUE_INDEX = "feedback_survey_session_idx";

const finishedStates: ReadonlySet<string> = new Set(["ended", "failed"]);

export interface DecodedImage {
  readonly slot: FeedbackImageSlot;
  readonly bytes: Uint8Array;
}

const storeOf = (appId: number): FeedbackStore =>
  isEgsAppId(appId) ? "epic" : isOwnAppId(appId) ? "own" : "steam";

const isJpeg = (bytes: Uint8Array): boolean =>
  bytes.length >= 3 &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes[2] === 0xff;

/** `undefined` — хоть одна картинка не JPEG или больше лимита: не сохраняем ничего. */
export const decodeImages = (
  images: ReadonlyArray<FeedbackImageUpload>,
): ReadonlyArray<DecodedImage> | undefined => {
  const decoded: Array<DecodedImage> = [];
  for (const image of images) {
    const bytes = new Uint8Array(Buffer.from(image.base64, "base64"));
    if (!isJpeg(bytes) || bytes.length > FEEDBACK_MAX_IMAGE_BYTES)
      return undefined;
    decoded.push({ slot: image.slot, bytes });
  }
  return decoded;
};

/**
 * Смотрим только последнюю сессию: если по ней уже ответили или отказались, старые
 * не всплывают. Идущая сессия тоже последняя — тогда плашки нет.
 */
export const pending = (
  userId: string,
  now: Date,
): Effect.Effect<PendingSurvey | null, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [last] = yield* db
      .select({
        id: sessions.id,
        appId: sessions.appId,
        state: sessions.state,
        endedAt: sessions.endedAt,
        stateSince: sessions.stateSince,
        gameName: games.name,
      })
      .from(sessions)
      .innerJoin(games, eq(games.appId, sessions.appId))
      .where(eq(sessions.userId, userId))
      .orderBy(desc(sessions.createdAt))
      .limit(1);
    if (last === undefined || !finishedStates.has(last.state)) return null;
    const finishedAt = last.endedAt ?? last.stateSince;
    if (now.getTime() - finishedAt.getTime() > FEEDBACK_SURVEY_WINDOW_MS)
      return null;
    const [answered] = yield* db
      .select({ id: feedback.id })
      .from(feedback)
      .where(and(eq(feedback.sessionId, last.id), eq(feedback.kind, "survey")))
      .limit(1);
    if (answered !== undefined) return null;
    const [dismissed] = yield* db
      .select({ sessionId: feedbackDismissals.sessionId })
      .from(feedbackDismissals)
      .where(
        and(
          eq(feedbackDismissals.userId, userId),
          eq(feedbackDismissals.sessionId, last.id),
        ),
      )
      .limit(1);
    if (dismissed !== undefined) return null;
    return {
      sessionId: last.id,
      appId: last.appId,
      gameName: last.gameName,
      store: storeOf(last.appId),
    };
  }).pipe(Effect.orDie);

/** Чужую или несуществующую сессию молча пропускаем. */
export const dismiss = (
  userId: string,
  sessionId: string,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [own] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
    if (own === undefined) return;
    yield* db
      .insert(feedbackDismissals)
      .values({ userId, sessionId })
      .onConflictDoNothing();
  }).pipe(Effect.orDie);

const imageRows = (feedbackId: string, images: ReadonlyArray<DecodedImage>) =>
  images.map((image, position) => ({
    id: crypto.randomUUID(),
    feedbackId,
    position,
    slot: image.slot,
    bytes: Buffer.from(image.bytes),
  }));

/**
 * `"unavailable"` — сессии нет, она чужая, ещё идёт или опрос по ней уже есть. Повтор
 * различаем по уникальному индексу: два одновременных «Отправить» оба проходят проверку.
 */
export const submitSurvey = (
  userId: string,
  sessionId: string,
  answers: SurveyAnswers,
  images: ReadonlyArray<DecodedImage>,
): Effect.Effect<"ok" | "unavailable", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [session] = yield* db
      .select({ appId: sessions.appId, state: sessions.state })
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
    if (session === undefined || !finishedStates.has(session.state))
      return "unavailable" as const;
    const id = crypto.randomUUID();
    return yield* db
      .transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.insert(feedback).values({
            id,
            kind: "survey",
            userId,
            sessionId,
            appId: session.appId,
            answers,
          });
          if (images.length > 0)
            yield* tx.insert(feedbackImages).values(imageRows(id, images));
        }),
      )
      .pipe(
        Effect.as("ok" as const),
        Effect.catch((error) =>
          violatedConstraint(error) === SURVEY_UNIQUE_INDEX
            ? Effect.succeed("unavailable" as const)
            : Effect.die(error),
        ),
      );
  }).pipe(Effect.orDie);

export const reportBug = (
  userId: string,
  report: {
    readonly text: string;
    readonly page: string;
    readonly userAgent: string | null;
  },
  images: ReadonlyArray<DecodedImage>,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const id = crypto.randomUUID();
    yield* db.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx.insert(feedback).values({
          id,
          kind: "bug",
          userId,
          text: report.text,
          page: report.page,
          userAgent: report.userAgent,
        });
        if (images.length > 0)
          yield* tx.insert(feedbackImages).values(imageRows(id, images));
      }),
    );
  }).pipe(Effect.orDie);

/** Байты картинки для админского маршрута; `undefined` — нет такой. */
export const imageBytes = (
  id: string,
): Effect.Effect<Uint8Array | undefined, never, Db> =>
  Db.use((db) =>
    db
      .select({ bytes: feedbackImages.bytes })
      .from(feedbackImages)
      .where(eq(feedbackImages.id, id)),
  ).pipe(
    Effect.map(([row]) => row?.bytes),
    Effect.orDie,
  );
