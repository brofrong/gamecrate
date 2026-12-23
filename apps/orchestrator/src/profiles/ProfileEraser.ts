// Профили удалённых аккаунтов (`profile_deletions`): объекты в S3 и копии на дисках серверов.
import { Db, profileDeletions } from "@cg/db";
import { type AgentCommand, FORGET_PROFILE_CAPABILITY } from "@cg/rpc";
import { and, asc, eq, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import {
  Cause,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  PubSub,
  Schedule,
} from "effect";
import { AgentHub, type AgentHubEvent } from "../agents/AgentHub";
import { OrchestratorConfig } from "../config";
import { logFailure } from "../logFailure";
import { deleteKeys, s3Client } from "../s3";

export const ERASE_INTERVAL = Duration.seconds(30);
export const ERASE_RETRY_AFTER = Duration.minutes(10);
const BATCH = 10;
/** Дольше срока копии на диске сервера (`PROFILE_CACHE_AGE` агента, 14 дней). */
export const KEEP_DELETIONS = Duration.days(15);

export interface ProfileEraserShape {
  readonly handle: (event: AgentHubEvent) => Effect.Effect<void>;
  readonly tick: (now: Date) => Effect.Effect<void>;
}

export interface ProfileObjects {
  readonly deletePrefix: (prefix: string) => Effect.Effect<void>;
}

const before = (now: Date, age: Duration.Duration) =>
  new Date(now.getTime() - Duration.toMillis(age));

const make = (objects: ProfileObjects) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const hub = yield* AgentHub;

    const forgetOn = (workerId: string, userId: string) => {
      const command: AgentCommand = { _tag: "ForgetProfile", userId };
      return hub
        .info(workerId)
        ?.capabilities?.includes(FORGET_PROFILE_CAPABILITY)
        ? hub.send(workerId, command)
        : Effect.void;
    };

    /** Подключившийся сервер мог пропустить команду — шлём все: повтор безвреден. */
    const handle: ProfileEraserShape["handle"] = (event) =>
      event._tag !== "Connected"
        ? Effect.void
        : db
            .select({ userId: profileDeletions.userId })
            .from(profileDeletions)
            .pipe(
              Effect.flatMap((rows) =>
                Effect.forEach(
                  rows,
                  ({ userId }) => forgetOn(event.workerId, userId),
                  { discard: true },
                ),
              ),
              logFailure("Sending profile deletions failed", {
                workerId: event.workerId,
              }),
            );

    const eraseOne = (userId: string, now: Date) =>
      Effect.gen(function* () {
        yield* objects.deletePrefix(`profiles/${userId}/`);
        for (const workerId of hub.connected())
          yield* forgetOn(workerId, userId);
        yield* db
          .update(profileDeletions)
          .set({ objectsDeletedAt: now, retryAt: null })
          .where(eq(profileDeletions.userId, userId));
        yield* Effect.logInfo("Profile of a deleted account erased", {
          userId,
        });
      }).pipe(
        // Одно недоступное хранилище не должно держать очередь: строка уходит в отсрочку.
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError(
                "Erasing a profile failed, will retry",
                Cause.pretty(cause),
              ).pipe(
                Effect.andThen(
                  db
                    .update(profileDeletions)
                    .set({
                      retryAt: new Date(
                        now.getTime() + Duration.toMillis(ERASE_RETRY_AFTER),
                      ),
                    })
                    .where(eq(profileDeletions.userId, userId)),
                ),
              ),
        ),
      );

    const tick: ProfileEraserShape["tick"] = (now) =>
      Effect.gen(function* () {
        const rows = yield* db
          .select({ userId: profileDeletions.userId })
          .from(profileDeletions)
          .where(
            and(
              isNull(profileDeletions.objectsDeletedAt),
              or(
                isNull(profileDeletions.retryAt),
                lte(profileDeletions.retryAt, now),
              ),
            ),
          )
          .orderBy(asc(profileDeletions.createdAt))
          .limit(BATCH);
        for (const { userId } of rows) yield* eraseOne(userId, now);
        yield* db
          .delete(profileDeletions)
          .where(
            and(
              isNotNull(profileDeletions.objectsDeletedAt),
              lt(
                profileDeletions.objectsDeletedAt,
                before(now, KEEP_DELETIONS),
              ),
            ),
          );
      }).pipe(logFailure("Profile eraser tick failed"));

    return { handle, tick } satisfies ProfileEraserShape;
  });

const startLoops = (eraser: ProfileEraserShape) =>
  Effect.gen(function* () {
    const hub = yield* AgentHub;
    const events = yield* hub.subscribe;
    yield* PubSub.take(events).pipe(
      Effect.flatMap(eraser.handle),
      Effect.forever,
      Effect.forkScoped,
    );
    yield* DateTime.nowAsDate.pipe(
      Effect.flatMap(eraser.tick),
      Effect.repeat(Schedule.spaced(ERASE_INTERVAL)),
      Effect.forkScoped,
    );
  });

export class ProfileEraser extends Context.Service<
  ProfileEraser,
  ProfileEraserShape
>()("@cg/orchestrator/ProfileEraser") {
  /** Без фоновых циклов: тесты вызывают `handle`/`tick` сами. */
  static readonly layerWithoutLoops = (
    objects: ProfileObjects,
  ): Layer.Layer<ProfileEraser, never, Db | AgentHub> =>
    Layer.effect(ProfileEraser, make(objects));

  static readonly layer: Layer.Layer<
    ProfileEraser,
    never,
    Db | AgentHub | OrchestratorConfig
  > = Layer.effect(
    ProfileEraser,
    Effect.gen(function* () {
      const config = yield* OrchestratorConfig;
      const client = s3Client({
        endpoint: config.s3Endpoint,
        bucket: config.s3Bucket,
        accessKey: config.s3AccessKey,
        secretKey: config.s3SecretKey,
      });
      const eraser = yield* make({
        deletePrefix: (prefix) => deleteKeys(client, prefix),
      });
      yield* startLoops(eraser);
      return eraser;
    }),
  );
}
