import { describe, expect, it } from "bun:test";
import { Db, profileDeletions } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { FORGET_PROFILE_CAPABILITY } from "@cg/rpc";
import { Effect, Layer, References } from "effect";
import { AgentHub, type WorkerInfo } from "../../src/agents/AgentHub";
import { ProfileEraser } from "../../src/profiles/ProfileEraser";
import { type FakeHub, makeFakeHub } from "../support";

const now = new Date("2026-12-23T12:00:00Z");
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

const worker = (workerId: string, capabilities?: string[]): WorkerInfo => ({
  workerId,
  publicIp: "",
  slots: 1,
  udpPortBase: 59000,
  roles: ["worker"],
  capabilities,
});

const run = <A, E>(
  body: (
    fake: FakeHub,
    s3: { deleted: string[]; down: boolean },
  ) => Effect.Effect<A, E, Db | ProfileEraser>,
) => {
  const fake = makeFakeHub();
  const s3 = { deleted: [] as string[], down: false };
  return Effect.runPromise(
    body(fake, s3).pipe(
      Effect.provideService(References.MinimumLogLevel, "None"),
      Effect.provide(
        ProfileEraser.layerWithoutLoops({
          deletePrefix: (prefix) =>
            s3.down
              ? Effect.die(new Error("S3 down"))
              : Effect.sync(() => void s3.deleted.push(prefix)),
        }).pipe(
          Layer.provide(Layer.succeed(AgentHub, fake.hub)),
          Layer.provideMerge(DbTest),
        ),
      ),
    ),
  );
};

const queue = (userId: string) =>
  Db.use((db) =>
    db.insert(profileDeletions).values({ userId, createdAt: now }),
  );
const rows = Db.use((db) => db.select().from(profileDeletions));
const tick = (at: Date) => ProfileEraser.use((eraser) => eraser.tick(at));

describe("ProfileEraser", () => {
  it("erases the player's folder once and tells connected agents that can forget", () =>
    run((fake, s3) =>
      Effect.gen(function* () {
        fake.infos.set("new", worker("new", [FORGET_PROFILE_CAPABILITY]));
        fake.infos.set("old", worker("old"));
        yield* queue("u1");
        yield* tick(now);
        yield* tick(later(1));
        expect(s3.deleted).toEqual(["profiles/u1/"]);
        expect(fake.sent).toEqual([
          {
            workerId: "new",
            command: { _tag: "ForgetProfile", userId: "u1" },
          },
        ]);
        expect((yield* rows)[0]?.objectsDeletedAt).toEqual(now);
      }),
    ));

  it("retries later when the storage is down", () =>
    run((_, s3) =>
      Effect.gen(function* () {
        yield* queue("u1");
        s3.down = true;
        yield* tick(now);
        s3.down = false;
        yield* tick(later(5));
        expect(s3.deleted).toEqual([]);
        yield* tick(later(11));
        expect(s3.deleted).toEqual(["profiles/u1/"]);
      }),
    ));

  it("tells a server that was offline when it connects, and forgets the row after 15 days", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* queue("u1");
        yield* tick(now);
        const info = worker("late", [FORGET_PROFILE_CAPABILITY]);
        fake.infos.set("late", info);
        yield* ProfileEraser.use((eraser) =>
          eraser.handle({
            _tag: "Connected",
            ...info,
            running: [],
            installs: [],
          }),
        );
        expect(fake.sent.map(({ workerId }) => workerId)).toEqual(["late"]);
        yield* tick(later(14 * 24 * 60));
        expect(yield* rows).toHaveLength(1);
        yield* tick(later(16 * 24 * 60));
        expect(yield* rows).toHaveLength(0);
      }),
    ));
});
