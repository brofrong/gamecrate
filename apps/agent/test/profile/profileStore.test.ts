import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeProfileCache } from "../../src/profile/profileCache";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Duration, Effect, Fiber, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { importProfileKey } from "../../src/profile/codec";
import {
  ProfileStore,
  ProfileStoreError,
  type ProfileStoreShape,
  transferTimeout,
} from "../../src/profile/ProfileStore";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const runError = <A, E>(effect: Effect.Effect<A, E>) =>
  run(Effect.flip(effect));

const gunzip = (bytes: Uint8Array) => Bun.gunzipSync(new Uint8Array(bytes));

const bucket = "cg-profiles-test";

/** Фейковый S3: хранит тела PUT по пути, отдаёт их на GET, удаляет на DELETE. Подписи не проверяет. */
const makeFakeS3 = () => {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const prefix = `/${bucket}/`;
      if (!url.pathname.startsWith(prefix))
        return new Response(null, { status: 404 });
      const key = url.pathname.slice(prefix.length);
      if (request.method === "PUT") {
        const bytes = new Uint8Array(await request.arrayBuffer());
        objects.set(key, bytes);
        return new Response(null, { status: 200 });
      }
      if (request.method === "GET") {
        const bytes = objects.get(key);
        if (!bytes) return new Response(null, { status: 404 });
        return new Response(bytes, { status: 200 });
      }
      if (request.method === "DELETE") {
        objects.delete(key);
        return new Response(null, { status: 204 });
      }
      if (request.method === "HEAD") {
        const bytes = objects.get(key);
        if (!bytes) return new Response(null, { status: 404 });
        return new Response(null, {
          status: 200,
          headers: { "content-length": String(bytes.length) },
        });
      }
      return new Response(null, { status: 404 });
    },
  });
  return { server, objects };
};

let fake: ReturnType<typeof makeFakeS3>;
let store: ProfileStoreShape;

beforeAll(async () => {
  fake = makeFakeS3();
  const profileKey = await run(
    importProfileKey(
      Redacted.make(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          "base64",
        ),
      ),
    ),
  );
  store = ProfileStore.make({
    endpoint: `http://127.0.0.1:${fake.server.port}`,
    bucket,
    accessKeyId: "test-access-key",
    secretAccessKey: "test-secret-key",
    profileKey,
  });
});

afterAll(() => {
  fake.server.stop(true);
});

describe("ProfileStore", () => {
  it("put uses profiles/<userId>/<uuid>.cgp and get returns the original tar", async () => {
    const tar = crypto.getRandomValues(new Uint8Array(2048));
    const { objectKey, sizeBytes } = await run(store.put("u1", tar));
    expect(objectKey).toMatch(/^profiles\/u1\/[0-9a-f-]{36}\.cgp$/);
    expect(sizeBytes).toBe(fake.objects.get(objectKey)?.length ?? -1);
    expect(sizeBytes).toBeGreaterThan(tar.length);

    const restored = await run(store.get(objectKey));
    expect(gunzip(restored)).toEqual(tar);
  });

  it("remove deletes the object so a later get fails", async () => {
    const tar = new TextEncoder().encode("profile data");
    const { objectKey } = await run(store.put("u2", tar));
    await run(store.remove(objectKey));
    const error = await runError(store.get(objectKey));
    expect(error).toBeInstanceOf(ProfileStoreError);
  });
});

describe("ProfileStore with a local cache", () => {
  let root: string;
  let cachedStore: ProfileStoreShape;
  let dir: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "cg-profile-store-"));
    dir = join(root, ".profiles");
    cachedStore = ProfileStore.make({
      endpoint: `http://127.0.0.1:${fake.server.port}`,
      bucket,
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
      profileKey: await run(
        importProfileKey(
          Redacted.make(
            Buffer.from(new Uint8Array(32).fill(9)).toString("base64"),
          ),
        ),
      ),
      cache: makeProfileCache({ dir }),
    });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("serves a saved profile without the remote store", async () => {
    const tar = new TextEncoder().encode("local profile");
    const { objectKey } = await run(cachedStore.put("c1", tar));
    fake.objects.delete(objectKey);
    expect(gunzip(await run(cachedStore.get(objectKey)))).toEqual(tar);
  });

  it("keeps the copy encrypted", async () => {
    const tar = new TextEncoder().encode("very secret token");
    await run(cachedStore.put("c2", tar));
    for (const name of readdirSync(dir))
      expect(readFileSync(join(dir, name)).includes("very secret")).toBe(false);
  });

  it("stores a downloaded profile for the next start", async () => {
    const tar = new TextEncoder().encode("downloaded");
    const { objectKey } = await run(cachedStore.put("c3", tar));
    rmSync(dir, { recursive: true, force: true });
    expect(gunzip(await run(cachedStore.get(objectKey)))).toEqual(tar);
    fake.objects.delete(objectKey);
    expect(gunzip(await run(cachedStore.get(objectKey)))).toEqual(tar);
  });

  it("falls back to the store when the copy is broken", async () => {
    const tar = new TextEncoder().encode("good profile");
    const { objectKey } = await run(cachedStore.put("c4", tar));
    for (const name of readdirSync(dir)) writeFileSync(join(dir, name), "junk");
    expect(gunzip(await run(cachedStore.get(objectKey)))).toEqual(tar);
    fake.objects.delete(objectKey);
    expect(gunzip(await run(cachedStore.get(objectKey)))).toEqual(tar);
  });

  it("remove deletes the copy too", async () => {
    const { objectKey } = await run(
      cachedStore.put("c5", new Uint8Array([1, 2, 3])),
    );
    await run(cachedStore.remove(objectKey));
    expect(await runError(cachedStore.get(objectKey))).toBeInstanceOf(
      ProfileStoreError,
    );
  });
});

describe("transferTimeout", () => {
  it("is 2 minutes for an empty transfer", () => {
    expect(Duration.toMillis(transferTimeout(0))).toBe(120_000);
  });

  it("is 2 minutes + 512 seconds for 1 GiB", () => {
    expect(Duration.toMillis(transferTimeout(1024 * 1024 * 1024))).toBe(
      632_000,
    );
  });
});

describe("ProfileStore timeouts", () => {
  /** S3, который принимает соединение, но никогда не отвечает. */
  let hang: ReturnType<typeof Bun.serve>;
  let hangingStore: ProfileStoreShape;

  beforeAll(async () => {
    hang = Bun.serve({
      port: 0,
      idleTimeout: 0,
      fetch: () => new Promise<Response>(() => {}),
    });
    const profileKey = await run(
      importProfileKey(
        Redacted.make(
          Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
            "base64",
          ),
        ),
      ),
    );
    hangingStore = ProfileStore.make({
      endpoint: `http://127.0.0.1:${hang.port}`,
      bucket,
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
      profileKey,
    });
  });

  afterAll(() => {
    hang.stop(true);
  });

  /**
   * Запускает операцию, двигает TestClock: до `before` она ещё идёт, к `after` — ProfileStoreError.
   * Перед первым `adjust` даёт реальному микротаску прокрутиться (например, `sealProfile` в `put`
   * до того, как таймаут посчитан от размера и гонка с `Effect.sleep` зарегистрирована) — иначе
   * большой `adjust` может пройти раньше, чем файбер успеет дойти до регистрации таймера, и обогнать
   * его дедлайн вперёд навсегда.
   */
  const timesOut = <A>(
    operation: Effect.Effect<A, ProfileStoreError>,
    before: `${number} seconds`,
    after: `${number} seconds`,
  ) =>
    run(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(Effect.flip(operation));
        yield* Effect.promise(
          () => new Promise((resolve) => setTimeout(resolve, 10)),
        );
        yield* TestClock.adjust(before);
        const early = fiber.pollUnsafe();
        yield* TestClock.adjust(after);
        return { early, error: yield* Fiber.join(fiber) };
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    );

  it("get that never answers fails with ProfileStoreError after 30 seconds", async () => {
    // get сначала stat() (узнать размер), а RustFS молчит и на него — таймаут падает там (30с),
    // до таймаута самой загрузки по размеру (transferTimeout) дело не доходит.
    const { early, error } = await timesOut(
      hangingStore.get("profiles/u1/x.cgp"),
      "29 seconds",
      "1 seconds",
    );
    expect(early).toBeUndefined();
    expect(error).toBeInstanceOf(ProfileStoreError);
    expect(error.operation).toBe("get");
    expect(error.message).toContain("timeout");
  });

  it("put that never answers fails with ProfileStoreError after 2 minutes", async () => {
    const { early, error } = await timesOut(
      hangingStore.put("u1", new Uint8Array([1, 2, 3])),
      "119 seconds",
      "1 seconds",
    );
    expect(early).toBeUndefined();
    expect(error).toBeInstanceOf(ProfileStoreError);
    expect(error.operation).toBe("put");
    expect(error.message).toContain("timeout");
  });

  it("remove that never answers fails with ProfileStoreError after 30 seconds", async () => {
    const { early, error } = await timesOut(
      hangingStore.remove("profiles/u1/x.cgp"),
      "29 seconds",
      "1 seconds",
    );
    expect(early).toBeUndefined();
    expect(error).toBeInstanceOf(ProfileStoreError);
    expect(error.operation).toBe("remove");
    expect(error.message).toContain("timeout");
  });
});
