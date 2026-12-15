// Хранилище пакетов «Из ящика»: multipart — подписанные запросы через подменённый `S3Fetch`,
// целые объекты — `Bun.S3Client` против фейкового S3 на `Bun.serve`.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import {
  Cause,
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
} from "effect";
import { ownGamesStoreConfig } from "../../src/config";
import {
  imageKey,
  type PackageObject,
  PackageStore,
  packageKey,
  S3Fetch,
} from "../../src/ownGames/PackageStore";

const sha256 = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const xml = (body: string, status = 200) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${body}`, {
    status,
    headers: { "content-type": "application/xml" },
  });

type Seen = {
  readonly method: string;
  readonly url: URL;
  readonly headers: Headers;
  readonly body: Uint8Array;
};

const seen: Seen[] = [];

/** Фейковый S3 для multipart: отвечает по методу и параметрам запроса. */
const fakeFetch = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const body = new Uint8Array(await request.arrayBuffer());
  seen.push({ method: request.method, url, headers: request.headers, body });
  const q = url.searchParams;
  const uploadId = q.get("uploadId");
  if (request.method === "POST" && q.has("uploads"))
    return xml(
      `<InitiateMultipartUploadResult><Bucket>cg-own-games</Bucket><Key>k</Key><UploadId>u1</UploadId></InitiateMultipartUploadResult>`,
    );
  if (request.method === "PUT" && q.has("partNumber")) {
    if (uploadId === "boom")
      return xml("<Error><Code>InternalError</Code></Error>", 500);
    return new Response(null, { headers: { etag: '"e"' } });
  }
  if (request.method === "GET" && uploadId !== null) {
    if (q.get("part-number-marker") === "2")
      return xml(
        `<ListPartsResult><IsTruncated>false</IsTruncated>
<Part><PartNumber>3</PartNumber><ETag>&quot;e3&quot;</ETag><Size>5</Size></Part></ListPartsResult>`,
      );
    return xml(
      `<ListPartsResult><PartNumberMarker>0</PartNumberMarker><NextPartNumberMarker>2</NextPartNumberMarker><IsTruncated>true</IsTruncated>
<Part><PartNumber>1</PartNumber><ETag>&quot;e1&quot;</ETag><Size>10</Size></Part>
<Part><PartNumber>2</PartNumber><ETag>&quot;e2&quot;</ETag><Size>10</Size></Part></ListPartsResult>`,
    );
  }
  if (request.method === "GET" && q.has("uploads")) {
    if (q.get("key-marker") === "packages/2/b.zip")
      return xml(
        `<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>
<Upload><Key>packages/3/c.zip</Key><UploadId>u-c</UploadId><Initiated>2026-12-10T00:00:00.000Z</Initiated></Upload>
</ListMultipartUploadsResult>`,
      );
    return xml(
      `<ListMultipartUploadsResult><IsTruncated>true</IsTruncated><NextKeyMarker>packages/2/b.zip</NextKeyMarker><NextUploadIdMarker>u-b</NextUploadIdMarker>
<Upload><Key>packages/1/a.zip</Key><UploadId>u-a</UploadId><Initiated>2026-12-12T00:00:00.000Z</Initiated></Upload>
<Upload><Key>packages/2/b.zip</Key><UploadId>u-b</UploadId><Initiated>2026-12-14T11:00:00.000Z</Initiated></Upload>
</ListMultipartUploadsResult>`,
    );
  }
  if (request.method === "POST" && uploadId !== null) {
    // S3 может ответить 200 с ошибкой в теле, когда сборка частей не удалась
    if (uploadId === "bad")
      return xml(
        "<Error><Code>InvalidPart</Code><Message>part 2</Message></Error>",
      );
    return xml(
      `<CompleteMultipartUploadResult><Key>k</Key><ETag>"x-3"</ETag></CompleteMultipartUploadResult>`,
    );
  }
  if (request.method === "DELETE" && uploadId !== null) {
    if (uploadId === "gone")
      return xml("<Error><Code>NoSuchUpload</Code></Error>", 404);
    return new Response(null, { status: 204 });
  }
  return xml("<Error><Code>NotImplemented</Code></Error>", 501);
};

/** Фейковый S3 для целых объектов (`Bun.S3Client`, path-style). */
const objects = new Map<string, { body: Uint8Array; type: string }>();
const objectRequests: string[] = [];
const s3 = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);
    objectRequests.push(`${request.method} ${path}${url.search}`);
    if (request.method === "GET" && url.searchParams.has("list-type")) {
      const prefix = url.searchParams.get("prefix") ?? "";
      const keys = [...objects.keys()]
        .map((key) => key.replace(/^\/cg-own-games\//, ""))
        .filter((key) => key.startsWith(prefix))
        .sort();
      // по одному ключу на страницу, чтобы проверить продолжение списка
      const token = url.searchParams.get("continuation-token");
      const start = token === null ? 0 : Number(token);
      const page = keys.slice(start, start + 1);
      const truncated = start + 1 < keys.length;
      return xml(
        `<ListBucketResult><Name>cg-own-games</Name><Prefix>${prefix}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>1</MaxKeys><IsTruncated>${truncated}</IsTruncated>${
          truncated
            ? `<NextContinuationToken>${start + 1}</NextContinuationToken>`
            : ""
        }${page
          .map(
            (key) =>
              `<Contents><Key>${key}</Key><Size>1</Size><ETag>"e"</ETag><LastModified>2026-12-14T00:00:00.000Z</LastModified><StorageClass>STANDARD</StorageClass></Contents>`,
          )
          .join("")}</ListBucketResult>`,
      );
    }
    if (request.method === "PUT") {
      objects.set(path, {
        body: new Uint8Array(await request.arrayBuffer()),
        type: request.headers.get("content-type") ?? "",
      });
      return new Response(null, { headers: { etag: '"x"' } });
    }
    if (request.method === "DELETE") {
      objects.delete(path);
      return new Response(null, { status: 204 });
    }
    const object = objects.get(path);
    if (path === "/cg-own-games/boom")
      return xml("<Error><Code>InternalError</Code></Error>", 500);
    if (object === undefined)
      return xml("<Error><Code>NoSuchKey</Code></Error>", 404);
    return new Response(
      request.method === "HEAD" ? null : object.body.slice(),
      {
        headers: {
          "content-type": object.type,
          "content-length": String(object.body.length),
          etag: '"x"',
        },
      },
    );
  },
});
afterAll(() => s3.stop(true));

const env = {
  OWN_GAMES_S3_ENDPOINT: `http://127.0.0.1:${s3.port}`,
  OWN_GAMES_S3_ACCESS_KEY: "ak-test",
  OWN_GAMES_S3_SECRET_KEY: "sk-secret-value",
};

const layerWith = (
  values: Record<string, string>,
  s3Fetch: (request: Request) => Promise<Response> = fakeFetch,
) =>
  PackageStore.layer.pipe(
    Layer.provide(Layer.succeed(S3Fetch, s3Fetch)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(values))),
  );

const layerWithFetch = (s3Fetch: (request: Request) => Promise<Response>) =>
  layerWith(env, s3Fetch);

const run = <A>(
  effect: Effect.Effect<A, never, PackageStore>,
  layer: Layer.Layer<PackageStore> = layerWith(env),
) => Effect.runPromise(Effect.provide(effect, layer));

const runExit = <A>(
  effect: Effect.Effect<A, never, PackageStore>,
  layer: Layer.Layer<PackageStore> = layerWith(env),
) => Effect.runPromise(Effect.exit(Effect.provide(effect, layer)));

/** Текст дефекта: ошибки S3 уходят в дефекты, а не в канал ошибок. */
const defectText = (exit: Exit.Exit<unknown>): string => {
  expect(Exit.isFailure(exit)).toBe(true);
  if (!Exit.isFailure(exit)) return "";
  return Cause.pretty(exit.cause);
};

const key = packageKey(1900000000, "v1", "tar.gz");

beforeEach(() => {
  seen.length = 0;
  objects.clear();
  objectRequests.length = 0;
});

describe("keys", () => {
  it("builds package and image keys", () => {
    expect(key).toBe("packages/1900000000/v1.tar.gz");
    const hash = sha256(new Uint8Array([1, 2, 3]));
    expect(imageKey(1900000000, hash)).toBe(
      `images/1900000000/${hash.slice(0, 16)}.jpg`,
    );
  });
});

describe("ownGamesStoreConfig", () => {
  const parse = (values: Record<string, string>) =>
    Effect.runPromise(
      Effect.exit(
        ownGamesStoreConfig.parse(ConfigProvider.fromUnknown(values)),
      ),
    );

  it("has defaults and no keys when nothing is set", async () => {
    const exit = await parse({});
    expect(Exit.isSuccess(exit)).toBe(true);
    if (!Exit.isSuccess(exit)) return;
    expect(exit.value.endpoint).toBe("http://cg-rustfs:9000");
    expect(exit.value.bucket).toBe("cg-own-games");
    expect(Option.isNone(exit.value.credentials)).toBe(true);
  });

  it("empty compose placeholders are the same as unset", async () => {
    const exit = await parse({
      OWN_GAMES_S3_ACCESS_KEY: "",
      OWN_GAMES_S3_SECRET_KEY: "",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    if (!Exit.isSuccess(exit)) return;
    expect(Option.isNone(exit.value.credentials)).toBe(true);
  });

  it("reads both keys as secrets", async () => {
    const exit = await parse(env);
    expect(Exit.isSuccess(exit)).toBe(true);
    if (!Exit.isSuccess(exit)) return;
    const credentials = Option.getOrThrow(exit.value.credentials);
    expect(Redacted.value(credentials.secretKey)).toBe("sk-secret-value");
    expect(String(credentials.secretKey)).not.toContain("sk-secret-value");
  });

  it("rejects a lone key", async () => {
    const exit = await parse({ OWN_GAMES_S3_ACCESS_KEY: "ak" });
    expect(Exit.isFailure(exit)).toBe(true);
  });
});

describe("PackageStore.layer multipart over signed fetch", () => {
  it("createUpload posts ?uploads and returns the upload id", async () => {
    const uploadId = await run(
      PackageStore.use((store) => store.createUpload(key)),
    );
    expect(uploadId).toBe("u1");
    const [request] = seen;
    expect(request?.method).toBe("POST");
    expect(request?.url.pathname).toBe(
      "/cg-own-games/packages/1900000000/v1.tar.gz",
    );
    expect(request?.url.searchParams.has("uploads")).toBe(true);
  });

  it("putPart sends a signed PUT ?partNumber=3&uploadId=u1 with the bytes", async () => {
    const bytes = new Uint8Array([9, 8, 7, 6]);
    await run(PackageStore.use((store) => store.putPart(key, "u1", 3, bytes)));
    expect(seen).toHaveLength(1);
    const [request] = seen;
    if (request === undefined) return;
    expect(request.method).toBe("PUT");
    expect(`${request.url.origin}${request.url.pathname}`).toBe(
      `${env.OWN_GAMES_S3_ENDPOINT}/cg-own-games/packages/1900000000/v1.tar.gz`,
    );
    expect(request.url.search).toBe("?partNumber=3&uploadId=u1");
    const authorization = request.headers.get("authorization") ?? "";
    expect(authorization).toStartWith("AWS4-HMAC-SHA256 Credential=ak-test/");
    expect(authorization).toContain("/us-east-1/s3/aws4_request");
    expect(authorization).not.toContain("sk-secret-value");
    expect(request.headers.get("x-amz-content-sha256")).toBe(
      "UNSIGNED-PAYLOAD",
    );
    expect(request.body).toEqual(bytes);
  });

  it("listParts follows NextPartNumberMarker across two pages", async () => {
    const parts = await run(
      PackageStore.use((store) => store.listParts(key, "u1")),
    );
    expect(parts).toEqual([
      { n: 1, size: 10, etag: '"e1"' },
      { n: 2, size: 10, etag: '"e2"' },
      { n: 3, size: 5, etag: '"e3"' },
    ]);
    expect(seen).toHaveLength(2);
    expect(seen[0]?.url.searchParams.get("uploadId")).toBe("u1");
    expect(seen[0]?.url.searchParams.has("part-number-marker")).toBe(false);
    expect(seen[1]?.url.searchParams.get("part-number-marker")).toBe("2");
  });

  it("complete posts the parts in ascending order", async () => {
    await run(
      PackageStore.use((store) =>
        store.complete(key, "u1", [
          { n: 2, etag: '"e2"' },
          { n: 1, etag: '"e1"' },
        ]),
      ),
    );
    const [request] = seen;
    expect(request?.method).toBe("POST");
    expect(request?.url.search).toBe("?uploadId=u1");
    const body = new TextDecoder().decode(request?.body);
    expect(body.indexOf("<PartNumber>1</PartNumber>")).toBeLessThan(
      body.indexOf("<PartNumber>2</PartNumber>"),
    );
    expect(body).toContain("<ETag>&quot;e1&quot;</ETag>");
  });

  it("complete dies on an error body with status 200", async () => {
    const exit = await runExit(
      PackageStore.use((store) =>
        store.complete(key, "bad", [{ n: 1, etag: '"e1"' }]),
      ),
    );
    expect(defectText(exit)).toContain("InvalidPart");
  });

  it("abort sends DELETE ?uploadId and tolerates an upload that is already gone", async () => {
    await run(PackageStore.use((store) => store.abort(key, "u1")));
    await run(PackageStore.use((store) => store.abort(key, "gone")));
    expect(seen.map((request) => request.method)).toEqual(["DELETE", "DELETE"]);
    expect(seen[0]?.url.search).toBe("?uploadId=u1");
  });

  it("staleUploads pages through ListMultipartUploads and keeps older ones", async () => {
    const stale = await run(
      PackageStore.use((store) =>
        store.staleUploads(new Date("2026-12-13T00:00:00.000Z")),
      ),
    );
    expect(stale).toEqual([
      { key: "packages/1/a.zip", uploadId: "u-a" },
      { key: "packages/3/c.zip", uploadId: "u-c" },
    ]);
    expect(seen).toHaveLength(2);
    expect(seen[0]?.url.pathname).toBe("/cg-own-games");
    expect(seen[1]?.url.searchParams.get("key-marker")).toBe(
      "packages/2/b.zip",
    );
    expect(seen[1]?.url.searchParams.get("upload-id-marker")).toBe("u-b");
  });

  it("a truncated page without a next marker is a defect, not a partial list", async () => {
    const truncated = (body: string) =>
      layerWithFetch(async (request) => {
        seen.push({
          method: request.method,
          url: new URL(request.url),
          headers: request.headers,
          body: new Uint8Array(),
        });
        return xml(body);
      });
    const parts = await runExit(
      PackageStore.use((store) => store.listParts(key, "u1")),
      truncated(
        `<ListPartsResult><IsTruncated>true</IsTruncated>
<Part><PartNumber>1</PartNumber><ETag>&quot;e1&quot;</ETag><Size>10</Size></Part></ListPartsResult>`,
      ),
    );
    expect(defectText(parts)).toContain("ListParts");
    const uploads = await runExit(
      PackageStore.use((store) => store.staleUploads(new Date())),
      truncated(
        `<ListMultipartUploadsResult><IsTruncated>true</IsTruncated>
<Upload><Key>packages/1/a.zip</Key><UploadId>u-a</UploadId><Initiated>2026-12-12T00:00:00.000Z</Initiated></Upload>
</ListMultipartUploadsResult>`,
      ),
    );
    expect(defectText(uploads)).toContain("ListMultipartUploads");
    // Без маркера — по одному запросу, без зацикливания.
    expect(seen).toHaveLength(2);
  });

  it("an S3 error is a defect with no secret in it", async () => {
    const exit = await runExit(
      PackageStore.use((store) =>
        store.putPart(key, "boom", 1, new Uint8Array(1)),
      ),
    );
    const text = defectText(exit);
    expect(text).toContain("InternalError");
    expect(text).not.toContain("sk-secret-value");
  });
});

describe("PackageStore.layer whole objects over Bun.S3Client", () => {
  it("putObject stores bytes with their type and getObject reads them back", async () => {
    const bytes = new Uint8Array([255, 216, 255, 1]);
    await run(
      PackageStore.use((store) =>
        store.putObject("images/1/abc.jpg", bytes, "image/jpeg"),
      ),
    );
    expect(objects.get("/cg-own-games/images/1/abc.jpg")).toEqual({
      body: bytes,
      type: "image/jpeg",
    });
    const response = await run(
      PackageStore.use((store) => store.getObject("images/1/abc.jpg")),
    );
    expect(response?.headers.get("content-type")).toBe("image/jpeg");
    expect(response?.headers.get("content-length")).toBe("4");
    expect(new Uint8Array((await response?.arrayBuffer()) ?? [])).toEqual(
      bytes,
    );
  });

  it("getObject answers undefined for a missing object", async () => {
    expect(
      await run(
        PackageStore.use((store) => store.getObject("images/1/no.jpg")),
      ),
    ).toBeUndefined();
  });

  it("getObject dies on a storage error", async () => {
    const exit = await runExit(
      PackageStore.use((store) => store.getObject("boom")),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("hash streams the object into SHA-256 and size", async () => {
    const bytes = new Uint8Array(300_000).map((_, i) => i % 251);
    objects.set(`/cg-own-games/${key}`, {
      body: bytes,
      type: "application/octet-stream",
    });
    expect(await run(PackageStore.use((store) => store.hash(key)))).toEqual({
      sha256: sha256(bytes),
      sizeBytes: bytes.length,
    });
  });

  it("deletePrefix removes every listed key under the prefix only", async () => {
    for (const name of [
      "images/7/a.jpg",
      "images/7/b.jpg",
      "images/7/c.jpg",
      "images/70/keep.jpg",
      "packages/7/v1.zip",
    ])
      objects.set(`/cg-own-games/${name}`, {
        body: new Uint8Array(1),
        type: "",
      });
    await run(PackageStore.use((store) => store.deletePrefix("images/7/")));
    expect([...objects.keys()].sort()).toEqual([
      "/cg-own-games/images/70/keep.jpg",
      "/cg-own-games/packages/7/v1.zip",
    ]);
    expect(objectRequests.filter((line) => line.startsWith("GET")).length).toBe(
      3,
    );
  });

  it("deletePrefix dies on an empty prefix or one without a trailing slash", async () => {
    objects.set("/cg-own-games/images/7/a.jpg", {
      body: new Uint8Array(1),
      type: "",
    });
    for (const prefix of ["", "/", "images/7"]) {
      const exit = await runExit(
        PackageStore.use((store) => store.deletePrefix(prefix)),
      );
      expect(defectText(exit)).toContain("недопустимый префикс");
    }
    expect(objects.size).toBe(1);
    expect(objectRequests).toHaveLength(0);
  });

  it("deleteObject removes one object", async () => {
    objects.set("/cg-own-games/images/1/x.jpg", {
      body: new Uint8Array(1),
      type: "",
    });
    await run(
      PackageStore.use((store) => store.deleteObject("images/1/x.jpg")),
    );
    expect(objects.has("/cg-own-games/images/1/x.jpg")).toBe(false);
  });
});

describe("PackageStore without keys", () => {
  it("reports configured only with keys", async () => {
    const configured = (layer: Layer.Layer<PackageStore>) =>
      run(
        PackageStore.use((store) => Effect.succeed(store.configured)),
        layer,
      );
    expect(await configured(layerWith(env))).toBe(true);
    expect(await configured(layerWith({}))).toBe(false);
    expect(await configured(PackageStore.none)).toBe(false);
    expect(await configured(PackageStore.test(new Map()))).toBe(true);
  });

  it("layer without OWN_GAMES_S3_* builds and dies on use", async () => {
    const exit = await runExit(
      PackageStore.use((store) => store.createUpload(key)),
      layerWith({}),
    );
    expect(defectText(exit)).toContain("не настроено");
    expect(seen).toHaveLength(0);
  });

  it("none dies on every method", async () => {
    const exit = await runExit(
      PackageStore.use((store) => store.getObject("images/1/a.jpg")),
      PackageStore.none,
    );
    expect(defectText(exit)).toContain("не настроено");
  });
});

describe("PackageStore.test", () => {
  it("assembles parts in order and hashes the result", async () => {
    const stored = new Map<string, PackageObject>();
    const one = new Uint8Array([1, 2, 3]);
    const two = new Uint8Array([4, 5]);
    const program = Effect.gen(function* () {
      const store = yield* PackageStore;
      const uploadId = yield* store.createUpload(key);
      yield* store.putPart(key, uploadId, 2, two);
      yield* store.putPart(key, uploadId, 1, one);
      const parts = yield* store.listParts(key, uploadId);
      yield* store.complete(key, uploadId, parts);
      return { parts, hash: yield* store.hash(key) };
    });
    const result = await run(program, PackageStore.test(stored));
    expect(result.parts.map((part) => [part.n, part.size])).toEqual([
      [1, 3],
      [2, 2],
    ]);
    const whole = new Uint8Array([1, 2, 3, 4, 5]);
    expect(result.hash).toEqual({ sha256: sha256(whole), sizeBytes: 5 });
    expect(stored.get(key)?.bytes).toEqual(whole);
  });

  it("keeps whole objects in the map", async () => {
    const stored = new Map<string, PackageObject>();
    const program = Effect.gen(function* () {
      const store = yield* PackageStore;
      yield* store.putObject(
        "images/1/a.jpg",
        new Uint8Array([1]),
        "image/jpeg",
      );
      yield* store.putObject(
        "images/1/b.jpg",
        new Uint8Array([2]),
        "image/jpeg",
      );
      const found = yield* store.getObject("images/1/a.jpg");
      const missing = yield* store.getObject("images/1/zzz.jpg");
      yield* store.deletePrefix("images/1/");
      return { found, missing };
    });
    const result = await run(program, PackageStore.test(stored));
    expect(result.found?.headers.get("content-type")).toBe("image/jpeg");
    expect(result.missing).toBeUndefined();
    expect(stored.size).toBe(0);
  });

  it("deletePrefix guards the prefix like the real store", async () => {
    const stored = new Map<string, PackageObject>([
      ["images/1/a.jpg", { bytes: new Uint8Array([1]), type: "image/jpeg" }],
    ]);
    for (const prefix of ["", "images/1"]) {
      const exit = await runExit(
        PackageStore.use((store) => store.deletePrefix(prefix)),
        PackageStore.test(stored),
      );
      expect(defectText(exit)).toContain("недопустимый префикс");
    }
    expect(stored.size).toBe(1);
  });
});
